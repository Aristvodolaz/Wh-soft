import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { TenantClient } from '../../../../infrastructure/database/tenant-client';
import { runAsTenant } from '../../../../shared/database/tenant-context';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import { Task } from '../../../tasks/domain/entities/task.entity';
import { TaskRepository } from '../../../tasks/infrastructure/repositories/task.repository';
import { DemandHistoryService } from './demand-history.service';
import { ReplenishmentScheduler } from './replenishment-scheduler';
import { ReplenishmentService } from './replenishment.service';

/**
 * Loaded history → forecast → REPLENISH task → worker → stock, with row-level security, as an ordinary role.
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings of a superuser, a migrated *_test database.
 */
/** Today of the test organisations (time_zone is UTC), whatever the clock and zone of the database server. */
const TODAY = `(now() AT TIME ZONE 'UTC')::date`;
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('replenishment (PostgreSQL, ordinary role, row-level security)', () => {
  const role = `opt_${randomUUID().slice(0, 8)}`;
  const tenants: string[] = [];
  let owner: DataSource;
  /** Two API processes: each has its own pool and scheduler. */
  let apps: Array<{
    db: DataSource;
    history: DemandHistoryService;
    service: ReplenishmentService;
    scheduler: ReplenishmentScheduler;
  }>;
  let tasks: TasksService;

  const connect = (username: string, password: string | undefined, extra = {}) =>
    new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username,
      password,
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
      extra,
    }).initialize();

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test')) {
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    }
    owner = await connect(process.env.ORDERS_PG_USER!, process.env.ORDERS_PG_PASSWORD);
    await owner.query(`CREATE ROLE ${role} LOGIN PASSWORD 'x'`);
    await owner.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
    );
    apps = await Promise.all(
      [1, 2].map(async () => {
        const db = await connect(role, 'x', { Client: TenantClient, max: 4 });
        const history = new DemandHistoryService(db, new CommandScopeService(db));
        const service = new ReplenishmentService(db, history);
        return { db, history, service, scheduler: new ReplenishmentScheduler(db, service) };
      }),
    );
    const { db } = apps[0];
    tasks = new TasksService(
      new TaskRepository(db.getRepository(Task)),
      { findById: async (id: string) => ({ id, isActive: true }) } as never,
      { publish: jest.fn() } as never,
      new CommandScopeService(db),
      db,
    );
  }, 30000);

  afterAll(async () => {
    for (const app of apps ?? []) await app.db.destroy();
    if (!owner?.isInitialized) return;
    for (const id of tenants) {
      for (const table of [
        'task_effects',
        'task_events',
        'demand_history',
        'inventory_movements',
        'tasks',
        'inventory_items',
        'products',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [id]);
      }
      await owner.query(`DELETE FROM tenants WHERE id = $1`, [id]);
    }
    await owner.query(`DROP OWNED BY ${role}`);
    await owner.query(`DROP ROLE ${role}`);
    await owner.destroy();
  });

  /** 10 units a day; `pick` units in the cell goods are shipped from, `reserve` units in another cell. */
  async function world(
    opts: {
      pick?: number;
      reserve?: number;
      status?: string;
      modules?: string[] | null;
      firstDay?: number;
      lastDay?: number;
      shipped?: boolean;
    } = {},
  ) {
    const w = {
      tenantId: randomUUID(),
      warehouseId: randomUUID(),
      zoneId: randomUUID(),
      productId: randomUUID(),
      pickCell: randomUUID(),
      reserveCell: randomUUID(),
      pickItem: randomUUID(),
    };
    const worker = { id: randomUUID(), tenantId: w.tenantId, role: 'WORKER' };
    tenants.push(w.tenantId);
    await owner.query(
      `INSERT INTO tenants (id, name, slug, subscription_status, activated_at, plan_modules) VALUES ($1,'R',$2,$3,now(),$4)`,
      [
        w.tenantId,
        `repl-${w.tenantId}`,
        opts.status ?? 'ACTIVE',
        opts.modules ? JSON.stringify(opts.modules) : null,
      ],
    );
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1,$2,$3,'И','И','WORKER')`,
      [worker.id, w.tenantId, `${worker.id}@example.test`],
    );
    await owner.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      w.warehouseId,
      w.tenantId,
    ]);
    await owner.query(
      `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,$3,'Z','Z','STORAGE')`,
      [w.zoneId, w.tenantId, w.warehouseId],
    );
    await owner.query(
      `INSERT INTO products (id, tenant_id, sku, name, weight) VALUES ($1,$2,'S-1','Товар',1)`,
      [w.productId, w.tenantId],
    );
    for (const [cell, code] of [
      [w.pickCell, 'PICK'],
      [w.reserveCell, 'TOP'],
    ]) {
      await owner.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code) VALUES ($1,$2,$3,$4,$5)`,
        [cell, w.tenantId, w.warehouseId, w.zoneId, code],
      );
    }
    const put = (id: string, cell: string, quantity: number) =>
      owner.query(
        `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, w.tenantId, w.warehouseId, w.productId, cell, quantity],
      );
    await put(w.pickItem, w.pickCell, opts.pick ?? 8);
    if (opts.reserve !== 0) await put(randomUUID(), w.reserveCell, opts.reserve ?? 500);
    if (opts.shipped !== false) {
      await owner.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, from_cell_id, completed_at)
         VALUES ($1,$2,$3,$4,'OUTBOUND','COMPLETED',10,$5, now() - interval '1 day')`,
        [w.tenantId, w.warehouseId, w.productId, w.pickItem, w.pickCell],
      );
    }
    const lines = ['артикул;дата;количество'];
    for (let n = opts.firstDay ?? 89; n >= (opts.lastDay ?? 1); n -= 1) {
      const [{ day }] = await owner.query(
        `SELECT to_char(${TODAY} - $1::int, 'YYYY-MM-DD') AS day`,
        [n],
      );
      lines.push(`S-1;${day};10`);
    }
    await runAsTenant(w.tenantId, () =>
      apps[0].history.importCsv(w.tenantId, w.warehouseId, Buffer.from(lines.join('\n')), false),
    );
    const open = (): Promise<Array<Record<string, unknown>>> =>
      owner.query(
        `SELECT id, type, status, quantity, from_cell_id, to_cell_id, title, metadata FROM tasks WHERE tenant_id = $1`,
        [w.tenantId],
      );
    const cells = async () =>
      Object.fromEntries(
        (
          await owner.query(
            `SELECT c.code, SUM(i.quantity)::int AS n FROM inventory_items i JOIN cells c ON c.id = i.cell_id WHERE i.tenant_id = $1 GROUP BY 1`,
            [w.tenantId],
          )
        ).map((r: { code: string; n: number }) => [r.code, r.n]),
      );
    const item = async () =>
      (await runAsTenant(w.tenantId, () => apps[0].service.forecast(w.tenantId, w.warehouseId)))
        .items[0];
    const generate = (app = apps[0]) =>
      runAsTenant(w.tenantId, () => app.service.generateTasks(w.tenantId, w.warehouseId));
    return { ...w, worker, open, cells, item, generate };
  }

  it('creates one task from loaded history with several processes and the button, and the worker moves the stock once', async () => {
    const w = await world();
    const noModule = await world({ modules: ['LOADING'] });
    const suspended = await world({ status: 'SUSPENDED' });
    expect(await apps[0].db.query('SELECT id FROM warehouses')).toEqual([]); // no context, no rows
    expect(await w.item()).toMatchObject({
      pickCellId: w.pickCell,
      pickQty: 8,
      reserveQty: 500,
      availableQty: 508,
      needsReplenishment: true,
    });

    await Promise.all([
      apps[0].scheduler.tick(),
      apps[1].scheduler.tick(),
      w.generate(apps[0]),
      w.generate(apps[1]),
    ]);
    await apps[1].scheduler.tick();
    const [task, ...more] = await w.open();
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      type: 'REPLENISH',
      status: 'PENDING',
      from_cell_id: w.reserveCell,
      to_cell_id: w.pickCell,
      title: 'Пополнить S-1: TOP → PICK',
      metadata: { sku: 'S-1', barcode: 'S-1', fromCellCode: 'TOP', toCellCode: 'PICK' },
    });
    expect(await noModule.open()).toEqual([]);
    expect(await suspended.open()).toEqual([]);

    const id = task.id as string;
    await runAsTenant(w.tenantId, async () => {
      expect(await tasks.getTask(w.worker, id)).toMatchObject({ status: 'PENDING' });
      const other = { ...w.worker, id: randomUUID() };
      const claims = await Promise.allSettled([
        tasks.claimTask(w.worker, id),
        tasks.claimTask(other, id),
      ]);
      expect(claims.filter((c) => c.status === 'fulfilled')).toHaveLength(1);
    });
    await owner.query(`UPDATE tasks SET assigned_to = $2 WHERE id = $1`, [id, w.worker.id]);
    await runAsTenant(w.tenantId, async () => {
      await tasks.startTask(w.worker, id);
      const done = await Promise.allSettled([1, 2].map(() => tasks.completeTask(w.worker, id)));
      expect(done.some((r) => r.status === 'fulfilled')).toBe(true);
    });
    const quantity = Number(task.quantity);
    expect(await w.cells()).toEqual({ PICK: 8 + quantity, TOP: 500 - quantity });
    const moves = await owner.query(
      `SELECT quantity FROM inventory_movements WHERE tenant_id = $1 AND type = 'TRANSFER'`,
      [w.tenantId],
    );
    expect(moves).toEqual([{ quantity }]);

    await apps[0].scheduler.tick();
    expect(await w.open()).toHaveLength(1); // the cell is full again
  });

  it('asks for no more than the source and the pick cell can take, and for nothing without a source', async () => {
    const little = await world({ reserve: 6 });
    await little.generate();
    expect((await little.open())[0]).toMatchObject({ quantity: 6 });

    const small = await world();
    await owner.query(`UPDATE cells SET max_weight = 20 WHERE id = $1`, [small.pickCell]);
    await small.generate();
    expect((await small.open())[0]).toMatchObject({ quantity: 12 });

    const narrow = await world();
    await owner.query(
      `UPDATE cells SET length_cm = 50, width_cm = 50, height_cm = 50 WHERE id = $1`,
      [narrow.pickCell],
    );
    await owner.query(`UPDATE products SET attributes = $2 WHERE id = $1`, [
      narrow.productId,
      { dimensions: { length: 200, width: 30, height: 30 } },
    ]);
    expect(await narrow.generate()).toMatchObject({ created: 0, skipped: 1 });

    const none = await world({ reserve: 0 });
    expect(await none.item()).toMatchObject({ needsReplenishment: true, reserveQty: 0 });
    expect(await none.generate()).toMatchObject({ created: 0, skipped: 1 });
    const expired = await world();
    await owner.query(
      `UPDATE inventory_items SET expiry_date = ${TODAY} - 1 WHERE tenant_id = $1 AND cell_id = $2`,
      [expired.tenantId, expired.reserveCell],
    );
    expect((await expired.generate()).created).toBe(0);
  });

  it('counts goods on their way to the pick cell and goods another task takes from the source', async () => {
    const w = await world();
    await owner.query(`UPDATE cells SET max_weight = 50 WHERE id = $1`, [w.pickCell]);
    const move = (type: string, quantity: number, from: string | null, to: string | null) =>
      owner.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, title, product_id, quantity, from_cell_id, to_cell_id)
         VALUES ($1,$2,$3::task_type_enum,'x',$4,$5,$6,$7)`,
        [w.tenantId, w.warehouseId, type, w.productId, quantity, from, to],
      );
    await move('PUT_AWAY', 12, null, w.pickCell);
    expect((await w.generate()).created).toBe(1);
    const planned = (await w.open()).find((t) => t.type === 'REPLENISH');
    expect(planned).toMatchObject({ quantity: 30 }); // 50 kg − 8 in the cell − 12 on the way

    const busy = await world({ reserve: 20 });
    await owner.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, title, product_id, quantity, from_cell_id)
       VALUES ($1,$2,'TRANSFER','x',$3,20,$4)`,
      [busy.tenantId, busy.warehouseId, busy.productId, busy.reserveCell],
    );
    expect(await busy.item()).toMatchObject({ needsReplenishment: true, sourceCellCode: null });
    expect((await busy.generate()).created).toBe(0);
  });

  it('tells the manager the source, the reason and the confidence, and ignores expired goods in the pick cell', async () => {
    const w = await world({ pick: 300 });
    expect(await w.item()).toMatchObject({
      needsReplenishment: false,
      sourceCellCode: null,
      reason: null,
      confidence: { level: 'HIGH' },
    });
    await owner.query(
      `UPDATE inventory_items SET expiry_date = ${TODAY} - 1 WHERE tenant_id = $1 AND cell_id = $2`,
      [w.tenantId, w.pickCell],
    );
    expect(await w.item()).toMatchObject({
      pickQty: 0,
      needsReplenishment: true,
      sourceCellCode: 'TOP',
      reason: expect.stringContaining('Ячейка отбора пуста'),
    });
    const short = await world({ shipped: false, lastDay: 70 });
    expect((await short.item()).confidence).toBeNull();
  });

  it('lets a warehouse choose the lead time and switch automatic replenishment off', async () => {
    const w = await world({ pick: 60 }); // about six days
    const save = (autoEnabled: boolean, leadTimeHours: number) =>
      runAsTenant(w.tenantId, () =>
        apps[0].service.saveSettings(w.tenantId, w.warehouseId, {
          autoEnabled,
          leadTimeHours,
          safetyHours: 0,
        }),
      );
    const read = () =>
      runAsTenant(w.tenantId, () => apps[1].service.settings(w.tenantId, w.warehouseId));
    expect(await read()).toMatchObject({ autoEnabled: true, leadTimeHours: 24, safetyHours: 12 });
    await apps[0].scheduler.tick();
    expect(await w.open()).toEqual([]); // 36 hours ahead is too early

    await save(false, 168);
    expect(await read()).toMatchObject({ autoEnabled: false, leadTimeHours: 168, safetyHours: 0 });
    await apps[0].scheduler.tick();
    expect(await w.open()).toEqual([]); // off for this warehouse, the button still works
    await save(true, 168);
    await Promise.all(apps.map((app) => app.scheduler.tick()));
    expect(await w.open()).toHaveLength(1);

    const other = await world();
    await expect(
      runAsTenant(other.tenantId, () =>
        apps[0].service.saveSettings(other.tenantId, w.warehouseId, {
          autoEnabled: false,
          leadTimeHours: 1,
          safetyHours: 0,
        }),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('checks the forecast on the history of the warehouse', async () => {
    const w = await world({ firstDay: 130, lastDay: 20, shipped: false }); // the file ended 20 days ago
    const report = await runAsTenant(w.tenantId, () =>
      apps[0].service.accuracy(w.tenantId, w.warehouseId),
    );
    expect(report.windows).toHaveLength(3); // 111 days: 97 and two more weeks
    expect(report.total).toMatchObject({ cases: 3, depleted: 9, censored: 0 });
    expect(report.total.methods.model.depletionError).toBeCloseTo(0, 2);
    const young = await world();
    expect(
      (
        await runAsTenant(young.tenantId, () =>
          apps[0].service.accuracy(young.tenantId, young.warehouseId),
        )
      ).windows,
    ).toEqual([]);
  });

  it('checks the time to zero on the real stock of the cell, restored from the movements', async () => {
    const w = await world({ firstDay: 0, pick: 40, reserve: 5000, shipped: false });
    const move = (type: string, quantity: number, from: string, to: string | null, where: string) =>
      owner.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, from_cell_id, to_cell_id, notes, completed_at)
         SELECT $1,$2,$3,$4,$5::movement_type_enum,'COMPLETED',$6,$7,$8,
                CASE WHEN $5 = 'ADJUSTMENT' THEN 'before=40;after=37;reason=бой' END, now() - n * interval '1 day'
         FROM generate_series(1, 110) n WHERE ${where}`,
        [w.tenantId, w.warehouseId, w.productId, w.pickItem, type, quantity, from, to],
      );
    await move('OUTBOUND', 10, w.pickCell, null, 'true');
    await move('TRANSFER', 50, w.reserveCell, w.pickCell, 'n % 5 = 0');
    const check = () =>
      runAsTenant(w.tenantId, () =>
        apps[0].service.accuracy(w.tenantId, w.warehouseId, { maxWindows: 2, actualStock: true }),
      );
    const report = await check();
    expect(report.actualStock).toMatchObject({ used: 2, interrupted: 0, unknown: 0, broken: 0 });
    // A refill in the checked week changes neither the forecast nor the fact.
    expect(report.total.methods.model.depletionError).toBeCloseTo(0, 2);
    expect(report.total).toMatchObject({ depleted: 1, censored: 1 }); // 60 and 80 units, 70 sold in a week

    await move('ADJUSTMENT', 3, w.pickCell, w.pickCell, 'n = 7'); // the first day of the last week
    expect((await check()).actualStock).toMatchObject({ used: 1, interrupted: 1 });
  });

  it('refills a cell emptied by shipments, but not the old cell after a relocation', async () => {
    const w = await world({ pick: 0 });
    expect(await w.item()).toMatchObject({
      pickCellId: w.pickCell,
      urgency: 'URGENT',
      needsReplenishment: true,
    });
    await owner.query(
      `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, from_cell_id, to_cell_id, completed_at)
       VALUES ($1,$2,$3,$4,'TRANSFER','COMPLETED',10,$5,$6, now())`,
      [w.tenantId, w.warehouseId, w.productId, w.pickItem, w.pickCell, w.reserveCell],
    );
    expect(await w.item()).toMatchObject({ pickCellId: w.reserveCell, needsReplenishment: false });
  });

  it('does not refill an empty cell from which nothing was ever shipped', async () => {
    const w = await world({ pick: 0, shipped: false });
    expect(await w.item()).toMatchObject({ pickCellId: w.reserveCell, needsReplenishment: false });
  });

  it('does not take the days after an old file for days without sales', async () => {
    const w = await world({ lastDay: 30, shipped: false });
    expect((await w.item()).avgDailyDemand).toBeCloseTo(10, 1);
    const live = await world({ lastDay: 30 });
    expect((await live.item()).avgDailyDemand).toBeCloseTo(10, 1); // the gap up to the first own shipment
  });
});
