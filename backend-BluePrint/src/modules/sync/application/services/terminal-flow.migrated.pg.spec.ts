import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Task } from '../../../tasks/domain/entities/task.entity';
import { TaskRepository } from '../../../tasks/infrastructure/repositories/task.repository';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import { CellMapService } from '../../../warehouse/application/services/cell-map.service';
import { OperationResultDto, SyncOperationType } from '../dto/sync.dto';
import { SyncService } from './sync.service';
import { SlottingService } from '../../../optimization/application/services/slotting.service';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { rowsOf } from '../../../../shared/database/rows-of';
import { applyPlace, applyReceipt } from '../../../inventory/application/services/receive-stock';
import { Sql } from '../../../inventory/application/services/stock-move';

/**
 * The terminal's whole path on the MIGRATED schema: /sync/push → ledger → task → stock → cell map.
 * Uses the real TypeORM driver, whose result shapes the raw `pg` specs do not see.
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, database name ending in _test.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('terminal flow (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let sync: SyncService;
  let map: CellMapService;
  let tasks: TasksService;
  const tenants: string[] = [];

  beforeAll(async () => {
    const need = [
      'ORDERS_PG_HOST',
      'ORDERS_PG_PORT',
      'ORDERS_PG_DATABASE',
      'ORDERS_PG_USER',
      'ORDERS_PG_PASSWORD',
    ];
    const missing = need.filter((n) => !process.env[n]);
    if (missing.length) throw new Error(`Set ${missing.join(', ')}`);
    if (!process.env.ORDERS_PG_DATABASE!.endsWith('_test'))
      throw new Error('Database name must end with _test');
    ds = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
    });
    await ds.initialize();
    tasks = new TasksService(
      new TaskRepository(ds.getRepository(Task)),
      { findById: async (id: string) => ({ id, isActive: true }) } as never,
      { publish: jest.fn() } as never,
      new CommandScopeService(ds),
      ds,
    );
    sync = new SyncService(ds, {} as never, tasks);
    map = new CellMapService(ds);
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      for (const table of [
        'task_effects',
        'task_events',
        'slotting_applications',
        'inbound_receipts',
        'inventory_movements',
        'tasks',
        'order_items',
        'orders',
        'inventory_items',
        'products',
      ]) {
        await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [id]);
      }
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [id]);
    }
    await ds.destroy();
  });

  async function world(role = 'WORKER') {
    const w = {
      tenantId: randomUUID(),
      userId: randomUUID(),
      warehouseId: randomUUID(),
      zoneId: randomUUID(),
      cellA: randomUUID(),
      cellB: randomUUID(),
      productId: randomUUID(),
    };
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Flow',$2)`, [
      w.tenantId,
      `flow-${w.tenantId}`,
    ]);
    tenants.push(w.tenantId);
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'F','W',$3,$4)`,
      [w.userId, w.tenantId, `flow-${w.userId}@example.invalid`, role],
    );
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'WH','WH')`, [
      w.warehouseId,
      w.tenantId,
    ]);
    await ds.query(
      `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,$3,'Z','Z','STORAGE')`,
      [w.zoneId, w.tenantId, w.warehouseId],
    );
    for (const [id, code] of [
      [w.cellA, 'A-1'],
      [w.cellB, 'A-2'],
    ]) {
      await ds.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code) VALUES ($1,$2,$3,$4,$5)`,
        [id, w.tenantId, w.warehouseId, w.zoneId, code],
      );
    }
    await ds.query(
      `INSERT INTO products (id, tenant_id, sku, name, weight) VALUES ($1,$2,'SKU','P',1)`,
      [w.productId, w.tenantId],
    );
    const user = { sub: w.userId, tenantId: w.tenantId, role } as unknown as JwtPayload;
    return { ...w, user };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function task(
    w: World,
    type: string,
    over: { orderId?: string; quantity?: number; status?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO tasks (id, tenant_id, warehouse_id, type, title, status, assigned_to, assigned_at, started_at, order_id, quantity)
       VALUES ($1,$2,$3,$4,'T',$5,$6,now(),now(),$7,$8)`,
      [
        id,
        w.tenantId,
        w.warehouseId,
        type,
        over.status ?? 'IN_PROGRESS',
        w.userId,
        over.orderId ?? null,
        over.quantity ?? null,
      ],
    );
    return id;
  }

  async function supply(w: World, quantity: number): Promise<string> {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,$4,'INBOUND','CONFIRMED')`,
      [id, w.tenantId, w.warehouseId, `IN-${id.slice(0, 8)}`],
    );
    await ds.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,$4,$5)`,
      [randomUUID(), w.tenantId, id, w.productId, quantity],
    );
    return id;
  }

  async function push(
    w: World,
    type: SyncOperationType,
    payload: Record<string, unknown>,
    opId: string = randomUUID(),
  ): Promise<OperationResultDto> {
    const res = await sync.push(w.user, {
      deviceId: 'tsd-1',
      operations: [{ opId, type, occurredAt: new Date().toISOString(), payload }],
    });
    return res.results[0];
  }
  const complete = (w: World, taskId: string, scan: Record<string, unknown>, opId?: string) =>
    push(w, SyncOperationType.TASK_COMPLETE, { taskId, ...scan }, opId);

  const stock = (
    w: World,
  ): Promise<Array<{ id: string; cell_id: string | null; quantity: number }>> =>
    ds.query(
      `SELECT id, cell_id, quantity FROM inventory_items WHERE tenant_id = $1 AND quantity > 0 ORDER BY quantity`,
      [w.tenantId],
    );
  const movements = async (w: World): Promise<string[]> =>
    (
      await ds.query(
        `SELECT type FROM inventory_movements WHERE tenant_id = $1 ORDER BY created_at`,
        [w.tenantId],
      )
    ).map((m: { type: string }) => m.type);
  const status = async (taskId: string): Promise<string> =>
    (await ds.query(`SELECT status FROM tasks WHERE id = $1`, [taskId]))[0].status;

  it('receives, puts away and shows the stock on the cell map; a resend posts nothing twice', async () => {
    const w = await world();
    const receive = await task(w, 'RECEIVE', { status: 'ASSIGNED' });
    expect(await push(w, SyncOperationType.TASK_START, { taskId: receive })).toMatchObject({
      outcome: 'APPLIED',
    });
    const op = randomUUID();
    const scan = { productId: w.productId, cellId: w.cellA, quantity: 5 };
    const occurredAt = new Date().toISOString();
    const batch = {
      deviceId: 'tsd-1',
      operations: [
        {
          opId: op,
          type: SyncOperationType.TASK_COMPLETE,
          occurredAt,
          payload: { taskId: receive, ...scan },
        },
      ],
    };
    expect((await sync.push(w.user, batch)).results[0]).toMatchObject({ outcome: 'APPLIED' });
    expect((await sync.push(w.user, batch)).results[0]).toMatchObject({ outcome: 'DUPLICATE' });
    expect(await status(receive)).toBe('COMPLETED');
    const [item] = await stock(w);
    expect(item).toMatchObject({ cell_id: w.cellA, quantity: 5 });

    const put = await task(w, 'PUT_AWAY');
    expect(
      await complete(w, put, { inventoryItemId: item.id, cellId: w.cellB, quantity: 2 }),
    ).toMatchObject({ outcome: 'APPLIED' });
    expect(await movements(w)).toEqual(['INBOUND', 'TRANSFER']);
    const cells = await map.cellMap(w.tenantId, w.warehouseId);
    expect(cells.map((c) => [c.cellCode, c.status, c.totalQuantity])).toEqual([
      ['A-1', 'OCCUPIED', 3],
      ['A-2', 'OCCUPIED', 2],
    ]);
  });

  it('count: refused for a worker and for stale stock, posted for a manager', async () => {
    const w = await world('MANAGER');
    const receive = await task(w, 'RECEIVE');
    await complete(w, receive, { productId: w.productId, cellId: w.cellA, quantity: 5 });
    const [item] = await stock(w);
    const count = await task(w, 'COUNT');
    const scan = { inventoryItemId: item.id, quantity: 4 };

    await ds.query(`UPDATE users SET role = 'WORKER' WHERE id = $1`, [w.userId]);
    expect(await complete(w, count, { ...scan, expectedQuantity: 5 })).toMatchObject({
      outcome: 'REJECTED',
    });
    await ds.query(`UPDATE users SET role = 'MANAGER' WHERE id = $1`, [w.userId]);
    expect(await complete(w, count, { ...scan, expectedQuantity: 9 })).toMatchObject({
      outcome: 'REJECTED',
    });
    expect((await stock(w))[0].quantity).toBe(5);
    expect(await complete(w, count, { ...scan, expectedQuantity: 5 })).toMatchObject({
      outcome: 'APPLIED',
    });
    expect((await stock(w))[0].quantity).toBe(4);
  });

  it('two supplies of one product can be received into the same cell', async () => {
    const w = await world();
    for (const quantity of [3, 4]) {
      const t = await task(w, 'RECEIVE', { orderId: await supply(w, quantity) });
      expect(
        await complete(w, t, { productId: w.productId, cellId: w.cellA, quantity }),
      ).toMatchObject({ outcome: 'APPLIED' });
    }
    expect(await stock(w)).toEqual([expect.objectContaining({ cell_id: w.cellA, quantity: 7 })]);
  });

  it('a rejected completion leaves no stock behind (cell capacity exceeded after the receipt)', async () => {
    const w = await world();
    await ds.query(`UPDATE cells SET max_weight = 2 WHERE id = $1`, [w.cellA]);
    const t = await task(w, 'RECEIVE', { orderId: await supply(w, 5) });
    expect(
      await complete(w, t, { productId: w.productId, cellId: w.cellA, quantity: 5 }),
    ).toMatchObject({ outcome: 'REJECTED' });
    expect(await stock(w)).toEqual([]);
    expect(await movements(w)).toEqual([]);
    expect(await status(t)).toBe('IN_PROGRESS');
  });

  it('a supply line takes the rest in a second receipt; a third is refused, not silently dropped', async () => {
    const w = await world();
    const orderId = await supply(w, 5);
    const scan = { productId: w.productId, cellId: w.cellA };
    expect(
      await complete(w, await task(w, 'RECEIVE', { orderId }), { ...scan, quantity: 3 }),
    ).toMatchObject({ outcome: 'APPLIED' });
    const second = await task(w, 'RECEIVE', { orderId });
    expect(await complete(w, second, { ...scan, quantity: 2 })).toMatchObject({
      outcome: 'APPLIED',
    });
    const third = await task(w, 'RECEIVE', { orderId });
    expect(await complete(w, third, { ...scan, quantity: 1 })).toMatchObject({
      outcome: 'REJECTED',
    });
    expect(await status(third)).toBe('IN_PROGRESS');
  });

  it('unplaced units of two supplies join the balance row of the cell they are placed in', async () => {
    const w = await world();
    for (const quantity of [3, 4]) {
      const orderId = await supply(w, quantity);
      const [line] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1`, [orderId]);
      await ds.transaction(async (m) => {
        const sql: Sql = { query: async (text, params) => rowsOf(await m.query(text, params)) };
        const receipt = await applyReceipt(sql, {
          commandId: randomUUID(),
          tenantId: w.tenantId,
          orderId,
          orderItemId: line.id,
          warehouseId: w.warehouseId,
          actualQuantity: quantity,
          performedBy: w.userId,
        });
        await applyPlace(sql, {
          tenantId: w.tenantId,
          warehouseId: w.warehouseId,
          inventoryItemId: receipt.inventoryItemId!,
          cellId: w.cellA,
          performedBy: w.userId,
        });
      });
    }
    expect(await stock(w)).toEqual([expect.objectContaining({ cell_id: w.cellA, quantity: 7 })]);
  });

  it('one of two workers claims a free task; auto-assign returns the task it took', async () => {
    const w = await world();
    const second = randomUUID();
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'S','W',$3,'WORKER')`,
      [second, w.tenantId, `flow-${second}@example.invalid`],
    );
    const free = async (): Promise<string> => {
      const id = await task(w, 'PICK', { status: 'PENDING' });
      await ds.query(`UPDATE tasks SET assigned_to = NULL WHERE id = $1`, [id]);
      return id;
    };
    const actor = (id: string) =>
      ({ id, tenantId: w.tenantId, role: 'WORKER', readWarehouseIds: null }) as never;
    const contested = await free();
    const results = await Promise.allSettled([
      tasks.claimTask(actor(w.userId), contested),
      tasks.claimTask(actor(second), contested),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const next = await free();
    expect(await tasks.autoAssign(actor(second), w.warehouseId)).toMatchObject({
      id: next,
      assignedTo: second,
    });
  });

  it('replenishment and slotting tasks, which name no stock row, still move the stock', async () => {
    const w = await world();
    const cellC = randomUUID();
    await ds.query(
      `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code) VALUES ($1,$2,$3,$4,'A-3')`,
      [cellC, w.tenantId, w.warehouseId, w.zoneId],
    );
    const put = (cellId: string, quantity: number) =>
      ds.query(
        `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity) VALUES ($1,$2,$3,$4,$5)`,
        [w.tenantId, w.warehouseId, w.productId, cellId, quantity],
      );
    const move = async (type: string, from: string | null, quantity: number): Promise<string> => {
      const id = await task(w, type, { quantity });
      await ds.query(
        `UPDATE tasks SET product_id = $2, from_cell_id = $3, to_cell_id = $4 WHERE id = $1`,
        [id, w.productId, from, w.cellB],
      );
      return id;
    };
    const inCells = async () => new Map((await stock(w)).map((i) => [i.cell_id, i.quantity]));

    const empty = await move('REPLENISH', null, 4);
    expect(await complete(w, empty, {})).toMatchObject({ outcome: 'REJECTED' });
    expect(await status(empty)).toBe('IN_PROGRESS');

    await put(w.cellA, 10);
    expect(await complete(w, empty, {})).toMatchObject({ outcome: 'APPLIED' });
    expect(await inCells()).toEqual(
      new Map([
        [w.cellA, 6],
        [w.cellB, 4],
      ]),
    );

    await put(cellC, 10);
    const ambiguous = await move('REPLENISH', null, 2);
    expect(await complete(w, ambiguous, {})).toMatchObject({ outcome: 'REJECTED' });
    expect(await complete(w, ambiguous, { cellId: cellC })).toMatchObject({ outcome: 'APPLIED' });
    const planned = await move('TRANSFER', w.cellA, 6);
    expect(await complete(w, planned, { cellId: cellC })).toMatchObject({ outcome: 'REJECTED' });
    expect(await complete(w, planned, { cellId: w.cellA })).toMatchObject({ outcome: 'APPLIED' });
    expect(await inCells()).toEqual(
      new Map([
        [cellC, 8],
        [w.cellB, 12],
      ]),
    );
  });

  it('a slotting plan posts once, and finishing one move does not duplicate the others', async () => {
    const w = await world();
    const products = [w.productId, randomUUID()];
    await ds.query(
      `INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'S-2','Second')`,
      [products[1], w.tenantId],
    );
    await ds.query(`UPDATE zones SET type = 'STORAGE' WHERE id = $1`, [w.zoneId]);
    // Two near free cells; the stock sits far away.
    for (const [i, aisle] of ['1', '1', '8', '9'].entries()) {
      const id = randomUUID();
      await ds.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code, aisle, bay, level) VALUES ($1,$2,$3,$4,$5,$6,$7,'1')`,
        [id, w.tenantId, w.warehouseId, w.zoneId, `S-${i}`, aisle, String(i + 1)],
      );
      if (i < 2) continue;
      const item = randomUUID();
      await ds.query(
        `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity) VALUES ($1,$2,$3,$4,$5,5)`,
        [item, w.tenantId, w.warehouseId, products[i - 2], id],
      );
      await ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, from_cell_id, completed_at)
         SELECT $1,$2,$3,$4,'OUTBOUND','COMPLETED',1,$5, now() - (g || ' days')::interval FROM generate_series(1, 80) g`,
        [w.tenantId, w.warehouseId, products[i - 2], item, id],
      );
    }
    await ds.query(`UPDATE cells SET is_active = false WHERE id IN ($1, $2)`, [w.cellA, w.cellB]);
    const slotting = new SlottingService(ds);

    const plan = await slotting.plan(w.tenantId, w.warehouseId);
    expect(plan).toMatchObject({
      applicable: 2,
      moves: [{ quantity: 5, openTask: false }, { openTask: false }],
    });
    await expect(
      slotting.apply(w.tenantId, w.warehouseId, { planId: 'other' }),
    ).rejects.toMatchObject({ status: 409 });
    const both = await Promise.all(
      [1, 2].map(() => slotting.apply(w.tenantId, w.warehouseId, { planId: plan.planId })),
    );
    expect(both.map((r) => r.created).sort()).toEqual([0, 2]);

    const [first] = await ds.query(
      `SELECT id FROM tasks WHERE tenant_id = $1 ORDER BY id LIMIT 1`,
      [w.tenantId],
    );
    await ds.query(`UPDATE tasks SET status = 'IN_PROGRESS', assigned_to = $2 WHERE id = $1`, [
      first.id,
      w.userId,
    ]);
    expect(await complete(w, first.id, {})).toMatchObject({ outcome: 'APPLIED' });

    const after = await slotting.plan(w.tenantId, w.warehouseId);
    expect(after).toMatchObject({ applicable: 0, moves: [{ openTask: true }] });
    expect((await slotting.apply(w.tenantId, w.warehouseId, {})).created).toBe(0);
    const [{ n }] = await ds.query(`SELECT count(*)::int AS n FROM tasks WHERE tenant_id = $1`, [
      w.tenantId,
    ]);
    expect(n).toBe(2);
  });

  it('a completion that lost the race to another status is not reported as applied', async () => {
    const w = await world();
    const t = await task(w, 'PACK', { status: 'CANCELLED' });
    expect(await complete(w, t, {})).toMatchObject({ outcome: 'REJECTED' });
    expect(await status(t)).toBe('CANCELLED');
  });

  it('pull pages through tasks written in one instant without repeating or losing any', async () => {
    const w = await world();
    await ds.query(
      `INSERT INTO tasks (id, tenant_id, warehouse_id, type, title, status, assigned_to)
       SELECT gen_random_uuid(), $1, $2, 'PICK', 'T', 'ASSIGNED', $3 FROM generate_series(1, 5)`,
      [w.tenantId, w.warehouseId, w.userId],
    );
    await new Promise((r) => setTimeout(r, 5));
    const seen: string[] = [];
    let page = (await sync.pull(w.user, { limit: 2 })) as {
      cursor: string;
      nextCursor: string | null;
      tasks: Array<{ id: string }>;
    };
    seen.push(...page.tasks.map((t) => t.id));
    for (let i = 0; page.nextCursor && i < 6; i += 1) {
      const [afterUpdatedAt, afterId] = page.nextCursor.split('|');
      page = (await sync.pull(w.user, {
        limit: 2,
        afterUpdatedAt,
        afterId,
        until: page.cursor,
        snapshot: 'true',
      })) as typeof page;
      seen.push(...page.tasks.map((t) => t.id));
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });
});
