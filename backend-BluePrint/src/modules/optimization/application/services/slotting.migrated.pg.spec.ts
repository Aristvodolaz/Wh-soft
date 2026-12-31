import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import { Task } from '../../../tasks/domain/entities/task.entity';
import { TaskRepository } from '../../../tasks/infrastructure/repositories/task.repository';
import { rowsOf } from '../../../../shared/database/rows-of';
import { createNextStep } from './slotting-chain';
import { DEFAULT_SLOTTING } from './slotting-settings';
import { demandSql, SlottingService } from './slotting.service';

/** Slotting plan → worker tasks → stock on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_*, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('slotting (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let tasks: TasksService;
  let slotting: SlottingService;
  const tenants: string[] = [];

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test')) {
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    }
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
    slotting = new SlottingService(ds);
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      for (const table of [
        'task_effects',
        'task_events',
        'slotting_applications',
        'inventory_movements',
        'tasks',
        'inventory_items',
        'products',
      ]) {
        await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [id]);
      }
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [id]);
    }
    await ds.destroy();
  });

  /**
   * Cells stand in one row: NEAR, MID, FAR and the free SPARE behind them. `goods` = units and daily picks
   * per cell, so a slow product in NEAR and a fast one in FAR have to change places.
   */
  async function world(goods: Record<string, { quantity: number; picks: number; lots?: number }>) {
    const w = { tenantId: randomUUID(), warehouseId: randomUUID(), zoneId: randomUUID() };
    const worker = { id: randomUUID(), tenantId: w.tenantId, role: 'WORKER' };
    const cells: Record<string, string> = {};
    const products: Record<string, string> = {};
    tenants.push(w.tenantId);
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Slot',$2)`, [
      w.tenantId,
      `slot-${w.tenantId}`,
    ]);
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1,$2,$3,'И','И','WORKER')`,
      [worker.id, w.tenantId, `${worker.id}@example.test`],
    );
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      w.warehouseId,
      w.tenantId,
    ]);
    await ds.query(
      `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,$3,'Z','Z','STORAGE')`,
      [w.zoneId, w.tenantId, w.warehouseId],
    );
    for (const [i, code] of ['NEAR', 'MID', 'FAR', 'SPARE'].entries()) {
      cells[code] = randomUUID();
      await ds.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code, aisle, bay, level, max_weight)
         VALUES ($1,$2,$3,$4,$5,$6,'1','1',1000)`,
        [cells[code], w.tenantId, w.warehouseId, w.zoneId, code, String(i * 5 + 1)],
      );
    }
    for (const [code, { quantity, picks, lots = 1 }] of Object.entries(goods)) {
      const id = (products[code] = randomUUID());
      await ds.query(
        `INSERT INTO products (id, tenant_id, sku, name, weight) VALUES ($1,$2,$3,$3,1)`,
        [id, w.tenantId, `P-${code}`],
      );
      let item = '';
      for (let lot = 0; lot < lots; lot += 1) {
        item = randomUUID();
        await ds.query(
          `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            item,
            w.tenantId,
            w.warehouseId,
            id,
            cells[code],
            quantity / lots,
            lots > 1 ? `L${lot}` : null,
          ],
        );
      }
      await ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, from_cell_id, completed_at)
         SELECT $1,$2,$3,$4,'OUTBOUND','COMPLETED',1,$5, now() - ((g % 80) || ' days')::interval FROM generate_series(1, $6::int) g`,
        [w.tenantId, w.warehouseId, id, item, cells[code], picks],
      );
    }
    /** "P-NEAR@FAR=5", every product and cell with stock. */
    const stock = async (): Promise<string[]> =>
      (
        await ds.query(
          `SELECT p.sku || '@' || c.code || '=' || SUM(i.quantity) AS s FROM inventory_items i
           JOIN products p ON p.id = i.product_id JOIN cells c ON c.id = i.cell_id
           WHERE i.tenant_id = $1 AND i.quantity > 0 GROUP BY p.sku, c.code ORDER BY 1`,
          [w.tenantId],
        )
      ).map((r: { s: string }) => r.s);
    const open = (): Promise<Array<{ id: string; title: string; quantity: number }>> =>
      ds.query(
        `SELECT id, title, quantity FROM tasks WHERE tenant_id = $1 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS') ORDER BY title`,
        [w.tenantId],
      );
    const moved = async (): Promise<number> =>
      (
        await ds.query(
          `SELECT count(*)::int AS n FROM inventory_movements WHERE tenant_id = $1 AND type = 'TRANSFER'`,
          [w.tenantId],
        )
      )[0].n;
    /** The worker takes the task from the free pool, scans the lot it names and finishes it. */
    const work = async (id: string, quantity?: number) => {
      const [row] = await ds.query(
        `SELECT i.id FROM tasks t JOIN inventory_items i ON i.product_id = t.product_id AND i.cell_id = t.from_cell_id
           AND i.quantity > 0 AND i.lot_number IS NOT DISTINCT FROM t.metadata->>'lotNumber' WHERE t.id = $1`,
        [id],
      );
      await tasks.claimTask(worker, id);
      await tasks.startTask(worker, id);
      await tasks.completeTask(worker, id, { quantity, inventoryItemId: row.id });
    };
    const plan = () => slotting.plan(w.tenantId, w.warehouseId);
    const apply = (planId?: string) => slotting.apply(w.tenantId, w.warehouseId, { planId });
    return { ...w, cells, products, worker, stock, open, moved, work, plan, apply };
  }
  const SWAP = { NEAR: { quantity: 7, picks: 10 }, FAR: { quantity: 5, picks: 400 } };

  /** NEAR, MID and FAR are full; the products of NEAR and FAR have to change places. */
  const fullSwap = () => world({ ...SWAP, MID: { quantity: 3, picks: 100 } });

  it('swaps two products through a buffer cell, one task at a time, and posts each move once', async () => {
    const w = await fullSwap();
    const plan = await w.plan();
    expect(plan.applicable).toBe(2);
    expect(
      plan.moves.map((m) => [m.sku, m.fromCode, m.toCode, m.viaCode, m.manualReason]).sort(),
    ).toEqual([
      ['P-FAR', 'FAR', 'NEAR', 'SPARE', null],
      ['P-NEAR', 'NEAR', 'FAR', null, null],
    ]);

    const both = await Promise.all([w.apply(plan.planId), w.apply(plan.planId)]);
    expect(both.map((r) => r.created).sort()).toEqual([0, 1]);

    const titles: string[] = [];
    for (let task = (await w.open())[0]; task; task = (await w.open())[0]) {
      expect(await w.open()).toHaveLength(1);
      expect((await w.plan()).applicable).toBe(0);
      titles.push(task.title);
      await w.work(task.id);
      await expect(tasks.completeTask(w.worker, task.id)).rejects.toMatchObject({ status: 422 });
    }
    expect(titles).toEqual([
      'Переместить P-FAR: FAR → SPARE',
      'Переместить P-NEAR: NEAR → FAR',
      'Переместить P-FAR: SPARE → NEAR',
    ]);
    expect(await w.stock()).toEqual(['P-FAR@NEAR=5', 'P-MID@MID=3', 'P-NEAR@FAR=7']);
    expect(await w.moved()).toBe(3);
    expect((await w.plan()).moves).toEqual([]);
    await expect(w.apply(plan.planId)).rejects.toMatchObject({ status: 409 });
  });

  it.each([0, 1, 2])(
    'loses nothing when the work stops after %i steps, and a new plan finishes it',
    async (steps) => {
      const w = await fullSwap();
      await w.apply((await w.plan()).planId);
      for (let i = 0; i < steps; i += 1) await w.work((await w.open())[0].id);
      const before = await w.stock();
      const manager = { ...w.worker, role: 'MANAGER' };
      await tasks.cancelTask(manager, (await w.open())[0].id);
      expect(await w.open()).toEqual([]);
      expect(await w.stock()).toEqual(before);

      for (let round = 0; round < 3; round += 1) {
        const plan = await w.plan();
        if (plan.applicable === 0) break;
        expect((await w.apply(plan.planId)).created).toBeGreaterThan(0);
        for (let task = (await w.open())[0]; task; task = (await w.open())[0])
          await w.work(task.id);
      }
      expect(await w.stock()).toEqual(['P-FAR@NEAR=5', 'P-MID@MID=3', 'P-NEAR@FAR=7']);
    },
  );

  it('moves every lot of the cell and the rest of a partly done task before the next product comes in', async () => {
    const w = await world({
      NEAR: { quantity: 8, picks: 10, lots: 2 },
      FAR: { quantity: 5, picks: 400 },
      MID: { quantity: 3, picks: 100 },
    });
    await w.apply((await w.plan()).planId);
    await w.work((await w.open())[0].id, 2); // 2 of 5
    const seen: string[] = [];
    for (let task = (await w.open())[0]; task; task = (await w.open())[0]) {
      seen.push(`${task.title.split(': ')[1]} ${task.quantity}`);
      await w.work(task.id);
    }
    expect(seen).toEqual(['FAR → SPARE 3', 'NEAR → FAR 4', 'NEAR → FAR 4', 'SPARE → NEAR 5']);
    expect(await w.stock()).toEqual(['P-FAR@NEAR=5', 'P-MID@MID=3', 'P-NEAR@FAR=8']);
  });

  it('leaves reserved goods alone, before the plan and in the middle of it', async () => {
    const w = await fullSwap();
    const reserve = (code: string, n: number) =>
      ds.query(
        `UPDATE inventory_items SET reserved_quantity = $2 WHERE product_id = $1 AND quantity > 0`,
        [w.products[code], n],
      );
    await reserve('NEAR', 1);
    const held = await w.plan();
    expect(held.moves.map((m) => m.sku)).not.toContain('P-NEAR');
    expect(held.moves.map((m) => m.toCode)).not.toContain('NEAR');
    expect(held.skippedSkus).toEqual([
      expect.objectContaining({ sku: 'P-NEAR', reason: 'Зарезервирован под заказ' }),
    ]);

    await reserve('NEAR', 0);
    await w.apply((await w.plan()).planId);
    await reserve('NEAR', 2);
    const [first] = await w.open();
    await w.work(first.id);
    expect(await w.open()).toEqual([]);
    const [{ description }] = await ds.query(`SELECT description FROM tasks WHERE id = $1`, [
      first.id,
    ]);
    expect(description).toContain('товар зарезервирован под заказ');
    expect(await w.stock()).toEqual(['P-FAR@SPARE=5', 'P-MID@MID=3', 'P-NEAR@NEAR=7']);
    const [{ held: still }] = await ds.query(
      `SELECT SUM(reserved_quantity)::int AS held FROM inventory_items WHERE tenant_id = $1`,
      [w.tenantId],
    );
    expect(still).toBe(2);
  });

  it('explains a swap without a suitable buffer and creates nothing for it', async () => {
    const w = await fullSwap();
    await ds.query(`UPDATE cells SET max_weight = 1 WHERE id = $1`, [w.cells.SPARE]);
    const plan = await w.plan();
    expect(plan).toMatchObject({ applicable: 0 });
    expect(plan.moves.map((m) => m.manualReason)).toEqual(
      Array(2).fill(expect.stringContaining('ячейки для обмена нет')),
    );
    expect((await w.apply(plan.planId)).created).toBe(0);
    expect(await w.open()).toEqual([]);
  });

  it('counts exactly 90 whole days of the organization, across a change to summer time', async () => {
    const w = await world({ NEAR: { quantity: 1, picks: 0 } });
    // Berlin turns the clock forward on 28 March 2027: the window starts at UTC+1 and ends at UTC+2.
    await ds.query(`UPDATE tenants SET time_zone = 'Europe/Berlin' WHERE id = $1`, [w.tenantId]);
    const ship = (at: string) =>
      ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, completed_at)
         SELECT tenant_id, warehouse_id, product_id, id, 'OUTBOUND', 'COMPLETED', 1, $2::timestamptz
         FROM inventory_items WHERE tenant_id = $1`,
        [w.tenantId, at],
      );
    const weeks = async (at: string): Promise<number[]> => {
      await ds.query(`DELETE FROM inventory_movements WHERE tenant_id = $1`, [w.tenantId]);
      await ship(at);
      const rows = await ds.query(demandSql(`DATE '2027-05-01'`), [w.tenantId, w.warehouseId]);
      return rows.map((r: { week: number }) => r.week);
    };
    expect(await weeks('2027-05-01T00:00:00+02:00')).toEqual([]); // today is not over
    expect(await weeks('2027-04-30T23:59:59+02:00')).toEqual([0]);
    expect(await weeks('2027-04-24T00:00:00+02:00')).toEqual([0]);
    expect(await weeks('2027-04-23T23:59:59+02:00')).toEqual([1]);
    expect(await weeks('2027-01-31T00:00:00+01:00')).toEqual([12]); // day 90
    expect(await weeks('2027-01-30T23:59:59+01:00')).toEqual([]); // day 91

    // The same edges through the service, relative to the real today.
    await ds.query(`DELETE FROM inventory_movements WHERE tenant_id = $1`, [w.tenantId]);
    const [{ first, today }] = await ds.query(
      `SELECT ((now() AT TIME ZONE 'Europe/Berlin')::date - 90)::timestamp AT TIME ZONE 'Europe/Berlin' AS first,
              date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin' AS today`,
    );
    for (const edge of [first, today]) {
      await ship(edge.toISOString());
      await ship(new Date(edge.getTime() - 1000).toISOString());
    }
    expect((await w.plan()).classified[0].picks).toBe(2);
  });

  it('classifies and warns by the settings of the warehouse', async () => {
    const w = await world({
      NEAR: { quantity: 1, picks: 60 },
      MID: { quantity: 1, picks: 30 },
      FAR: { quantity: 1, picks: 0 },
    });
    const classes = async () =>
      Object.fromEntries((await w.plan()).classified.map((c) => [c.sku, c.abc]));
    expect(await slotting.settings(w.tenantId, w.warehouseId)).toEqual(DEFAULT_SLOTTING);
    expect(await classes()).toEqual({ 'P-NEAR': 'A', 'P-MID': 'A', 'P-FAR': 'C' });

    const save = (over: object) =>
      slotting.saveSettings(w.tenantId, w.warehouseId, { ...DEFAULT_SLOTTING, ...over });
    expect(await save({ abcAPct: 50, heavyKg: 0.5, maxHeavyLevel: 1 })).toMatchObject({
      abcAPct: 50,
      heavyKg: 0.5,
    });
    expect(await classes()).toEqual({ 'P-NEAR': 'A', 'P-MID': 'B', 'P-FAR': 'C' });
    await ds.query(`UPDATE cells SET level = '2' WHERE id = $1`, [w.cells.MID]);
    const mid = (await w.plan()).classified.find((c) => c.sku === 'P-MID');
    expect(mid?.warnings.map((v) => v.code)).toContain('HEAVY_ABOVE_WAIST');

    for (const wrong of [{ abcAPct: 95 }, { xyzXPct: 100 }, { goldenFrom: 4 }]) {
      await expect(save(wrong)).rejects.toMatchObject({ status: 422 });
    }
    await expect(
      slotting.saveSettings(w.tenantId, randomUUID(), DEFAULT_SLOTTING),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('plans and creates only moves that the database accepts by size', async () => {
    const w = await fullSwap();
    const resize = (code: string, side: number) =>
      ds.query(`UPDATE cells SET length_cm = $2, width_cm = $2, height_cm = $2 WHERE id = $1`, [
        w.cells[code],
        side,
      ]);
    await ds.query(`UPDATE products SET attributes = $2 WHERE tenant_id = $1`, [
      w.tenantId,
      { dimensions: { length: 80, width: 30, height: 30 } },
    ]);
    await resize('SPARE', 50); // the only buffer is too small
    const held = await w.plan();
    expect(held.applicable).toBe(0);
    expect(held.moves[0].manualReason).toContain('ячейки для обмена нет');
    await resize('SPARE', 100);
    await w.apply((await w.plan()).planId);

    // The next cell became smaller while the first task was open: no task that must fail.
    await resize('FAR', 50);
    await w.work((await w.open())[0].id);
    expect(await w.open()).toEqual([]);
    const [{ description }] = await ds.query(
      `SELECT description FROM tasks WHERE tenant_id = $1 AND status = 'COMPLETED'`,
      [w.tenantId],
    );
    expect(description).toContain('Товар 80×30×30 см не помещается в ячейку FAR: 50×50×50 см');
  });

  it('proposes nothing for a cell whose place is not known', async () => {
    const w = await world({ FAR: { quantity: 5, picks: 400 }, MID: { quantity: 5, picks: 300 } });
    await ds.query(`UPDATE cells SET aisle = NULL WHERE id = ANY($1::uuid[])`, [
      [w.cells.NEAR, w.cells.MID],
    ]);
    const plan = await w.plan();
    expect(plan.unaddressedCells).toBe(2);
    expect(plan.moves.map((m) => m.toCode)).not.toContain('NEAR');
    expect(plan.skippedSkus).toEqual([
      expect.objectContaining({ sku: 'P-MID', reason: 'У ячейки не указаны ряд и стеллаж' }),
    ]);
  });

  it('leaves goods that are switched off in the catalogue where they are', async () => {
    const w = await world({ FAR: { quantity: 5, picks: 400 } });
    await ds.query(`UPDATE products SET is_active = false WHERE id = $1`, [w.products.FAR]);
    const plan = await w.plan();
    expect(plan.moves).toEqual([]);
    expect(plan.skippedSkus[0].reason).toBe('Товар отключён в каталоге');
  });

  it('compares the promised saving with the picks made since, once per relocation', async () => {
    const w = await world({ FAR: { quantity: 50, picks: 360 } });
    const effect = () => slotting.effect(w.tenantId, w.warehouseId);
    expect(await effect()).toMatchObject({ relocations: 0, forecastM: 0, actualM: 0 });
    const plan = await w.plan();
    const [move] = plan.moves;
    await w.apply(plan.planId);
    await w.work((await w.open())[0].id, 20); // the rest comes as a second task
    await w.work((await w.open())[0].id);
    const saved = await ds.query(
      `SELECT (metadata->>'savedTravelM')::float8 AS m FROM tasks WHERE tenant_id = $1 ORDER BY 1`,
      [w.tenantId],
    );
    expect(saved).toEqual([{ m: 0 }, { m: move.savedTravelM }]);

    await ds.query(
      `UPDATE tasks SET completed_at = now() - CASE WHEN metadata->>'savedTravelM' = '0'
         THEN interval '10 days' ELSE interval '9 days' END WHERE tenant_id = $1`,
      [w.tenantId],
    );
    const ship = (cell: string, n: number, days: number) =>
      ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, from_cell_id, completed_at)
         SELECT $1, $2, product_id, id, 'OUTBOUND', 'COMPLETED', 1, $3, now() - make_interval(days => $5)
         FROM (SELECT * FROM inventory_items WHERE tenant_id = $1 LIMIT 1) i, generate_series(1, $4::int)`,
        [w.tenantId, w.warehouseId, w.cells[cell], n, days],
      );
    await ship('NEAR', 18, 2);
    await ship('NEAR', 5, 20); // before the relocation
    await ship('FAR', 5, 2); // not from the new cell
    const perPick = move.savedTravelM / move.picks;
    const result = await effect();
    expect(result).toMatchObject({ relocations: 1, windowDays: 90, actualPicks: 18 });
    expect(result.forecastPicks).toBe(Math.round(move.picks / 10)); // 9 days of 90
    expect(result.actualM).toBe(Math.round(perPick * 18));
    expect(result.forecastM).toBeCloseTo((move.savedTravelM * 9) / 90, -1);
  });

  it('creates no task for goods heavier than the cell allows', async () => {
    const w = await world({ FAR: { quantity: 5, picks: 400 } });
    await ds.query(`UPDATE cells SET max_weight = 3 WHERE id = $1`, [w.cells.NEAR]);
    const step = { productId: w.products.FAR, fromCellId: w.cells.FAR, toCellId: w.cells.NEAR };
    const sql = { query: async (text: string, p?: unknown[]) => rowsOf(await ds.query(text, p)) };
    expect(
      await createNextStep(sql, {
        tenantId: w.tenantId,
        warehouseId: w.warehouseId,
        planId: 'x',
        steps: [{ ...step, savedTravelM: 1 }],
      }),
    ).toContain('превышен допустимый вес');
    expect(await w.open()).toEqual([]);
  });

  it('never plans into a cell that is shared, too weak or used by an open task', async () => {
    const w = await world({ FAR: { quantity: 5, picks: 400 } });
    const goal = async () => (await w.plan()).moves.map((m) => m.toCode);
    expect(await goal()).toEqual(['NEAR']);
    await ds.query(`UPDATE cells SET max_weight = 4 WHERE id = $1`, [w.cells.NEAR]);
    expect(await goal()).toEqual(['MID']);
    await ds.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, title, to_cell_id) VALUES ($1,$2,'PUT_AWAY','Размещение',$3)`,
      [w.tenantId, w.warehouseId, w.cells.MID],
    );
    expect(await goal()).toEqual([]);

    const s = await world({ NEAR: { quantity: 7, picks: 10 }, FAR: { quantity: 5, picks: 400 } });
    const other = randomUUID();
    await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'OTHER','O')`, [
      other,
      s.tenantId,
    ]);
    await ds.query(
      `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity) VALUES ($1,$2,$3,$4,1)`,
      [s.tenantId, s.warehouseId, other, s.cells.NEAR],
    );
    const plan = await s.plan();
    expect(plan.moves.map((m) => [m.sku, m.toCode])).toEqual([['P-FAR', 'MID']]);
    expect(plan.skippedSkus.map((k) => k.reason)).toEqual(
      Array(2).fill('В ячейке несколько товаров'),
    );
  });

  it('refuses a plan after the stock moved, and accepts the same plan again once its tasks are cancelled', async () => {
    const w = await fullSwap();
    const old = await w.plan();
    await ds.query(`UPDATE inventory_items SET quantity = quantity - 1 WHERE product_id = $1`, [
      w.products.FAR,
    ]);
    await expect(w.apply(old.planId)).rejects.toMatchObject({ status: 409 });
    expect(await w.open()).toEqual([]);

    const { planId } = await w.plan();
    expect((await w.apply(planId)).created).toBe(1);
    expect((await w.apply(planId)).created).toBe(0);
    await tasks.cancelTask({ ...w.worker, role: 'MANAGER' }, (await w.open())[0].id);
    expect((await w.apply(planId)).created).toBe(1);
  });
});
