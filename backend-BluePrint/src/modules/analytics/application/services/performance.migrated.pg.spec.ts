import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AnalyticsService } from './analytics.service';

/** KPIs on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('warehouse performance (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  const tenantId = randomUUID();
  const warehouseId = randomUUID();

  const order = (type: string, confirmed: number, shipped: number | null) =>
    ds.query(
      `INSERT INTO orders (tenant_id, warehouse_id, order_number, type, status, confirmed_at, shipped_at)
       VALUES ($1,$2,$3,$4::order_type_enum,$5::order_status_enum, NOW() - make_interval(hours => $6), NOW() - make_interval(hours => $7))`,
      [
        tenantId,
        warehouseId,
        randomUUID(),
        type,
        shipped === null ? 'CONFIRMED' : 'SHIPPED',
        confirmed,
        shipped,
      ],
    );
  /** `daysAgo` is when the task ended; it took 20 minutes. */
  const task = (
    type: string,
    status: string,
    metadata: object = {},
    daysAgo: number | null = null,
  ) =>
    ds.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, metadata, started_at, completed_at)
       VALUES ($1,$2,$3::task_type_enum,$4::task_status_enum,'T',$5,
               NOW() - make_interval(days => $6, mins => 20), NOW() - make_interval(days => $6))`,
      [tenantId, warehouseId, type, status, JSON.stringify(metadata), daysAgo],
    );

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
    });
    await ds.initialize();
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1::uuid,'KPI',$2)`, [
      tenantId,
      `kpi-${tenantId}`,
    ]);
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      warehouseId,
      tenantId,
    ]);
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const table of [
      'order_picks',
      'order_items',
      'inventory_movements',
      'employee_shifts',
      'tasks',
      'orders',
      'inventory_items',
      'cells',
      'zones',
      'products',
      'users',
      'warehouses',
    ])
      await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await ds.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await ds.destroy();
  });

  it('gives no numbers for an empty warehouse', async () => {
    expect(await new AnalyticsService(ds).getPerformance(tenantId, warehouseId)).toMatchObject({
      pickAccuracyPct: null,
      pickTaskSuccessPct: null,
      avgOrderHours: null,
      medianOrderHours: null,
      stockTurnover: null,
      staffLoadPct: null,
      shippedDay: 0,
      replenishment: { completed: 0, onTimePct: null },
      loading: { open: 0, completed: 0, avgMinutes: null, medianMinutes: null, avgVolumePct: null },
    });
  });

  it('counts accuracy, speed and module results for 30 days only', async () => {
    await order('OUTBOUND', 5, 1); // 4 h
    await order('OUTBOUND', 60, 50); // 10 h, not today
    await order('OUTBOUND', 200, 100); // 100 h
    await order('OUTBOUND', 900, 800); // before the period
    await order('INBOUND', 5, 1);
    await order('OUTBOUND', 5, null);
    for (let i = 0; i < 3; i++) await task('PICK', 'COMPLETED', {}, 1);
    await task('PICK', 'COMPLETED', {}, 40);
    await task('PICK', 'FAILED'); // completed_at stays empty
    await task('PICK', 'CANCELLED', {}, 1);
    await task('REPLENISH', 'PENDING');
    await task('TRANSFER', 'COMPLETED', { source: 'dynamic-slotting', savedTravelM: 120.4 }, 2);
    await task('TRANSFER', 'COMPLETED', {}, 2); // an ordinary move is not slotting
    await task('LOAD', 'COMPLETED', { loadingPlan: { volumePct: 60 } }, 2);
    await task('LOAD', 'COMPLETED', { loadingPlan: { volumePct: 51 } }, 2);

    const service = new AnalyticsService(ds);
    expect(await service.getPerformance(tenantId, warehouseId)).toEqual({
      warehouseId,
      pickAccuracyPct: null, // no lines were picked: the tasks above say nothing about mistakes
      pickedLines: 0,
      wrongLines: 0,
      pickTaskSuccessPct: 75,
      picksCompleted: 3,
      picksFailed: 1,
      shippedDay: 1,
      shippedMonth: 3,
      avgOrderHours: 38, // (4 + 10 + 100) / 3
      medianOrderHours: 10,
      stockTurnover: null,
      staffLoadPct: null,
      replenishment: {
        open: 1,
        completed: 0,
        avgMinutes: null,
        medianMinutes: null,
        onTimePct: null,
      },
      slotting: { open: 0, completed: 1, avgMinutes: 20, medianMinutes: 20, savedTravelM: 120 },
      loading: { open: 0, completed: 2, avgMinutes: 20, medianMinutes: 20, avgVolumePct: 55.5 },
    });
    expect(await service.getPerformance(randomUUID(), warehouseId)).toMatchObject({
      picksCompleted: 0,
      shippedMonth: 0,
    });
  });

  describe('on a warehouse with a known answer', () => {
    const warehouse = randomUUID();
    const [productId, zoneId, userId, orderId] = Array.from({ length: 4 }, () => randomUUID());
    const cells = Array.from({ length: 4 }, () => randomUUID());
    const items = Array.from({ length: 2 }, () => randomUUID());
    const lines = Array.from({ length: 5 }, () => randomUUID());
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

    const work = (type: string, status: string, start: number, end: number, due?: number) =>
      ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, assigned_to, assigned_at, started_at, completed_at, due_at)
         VALUES ($1,$2,$3::task_type_enum,$4::task_status_enum,'T',$5,$6,$7,$8,$9)`,
        [
          tenantId,
          warehouse,
          type,
          status,
          userId,
          ago(start + 100),
          ago(start),
          ago(end),
          due === undefined ? null : ago(due),
        ],
      );
    const move = (type: string, quantity: number, hours: number, notes: string | null = null) =>
      ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, notes, completed_at)
         VALUES ($1,$2,$3,$4,$5::movement_type_enum,'COMPLETED',$6,$7,$8)`,
        [tenantId, warehouse, productId, items[0], type, quantity, notes, ago(hours)],
      );
    const pick = (line: string, days: number) =>
      ds.query(
        `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode, created_at)
         VALUES (gen_random_uuid(),$1,$2,$3,$4,1,'S',$5)`,
        [tenantId, orderId, line, items[0], ago(days * 24)],
      );
    const mistake = (line: string, type: string) =>
      ds.query(
        `INSERT INTO pick_errors (tenant_id, order_id, order_item_id, pick_id, type, stage, quantity, registered_by)
         SELECT tenant_id, order_id, order_item_id, id, $2, 'CONTROL', 1, $3 FROM order_picks WHERE order_item_id = $1 LIMIT 1`,
        [line, type, userId],
      );

    beforeAll(async () => {
      await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'K','K')`, [
        warehouse,
        tenantId,
      ]);
      await ds.query(
        `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,$3,'Z','Z','STORAGE')`,
        [zoneId, tenantId, warehouse],
      );
      // Every flag says "occupied", as after a shipment that emptied the cell; goods lie in two of the four.
      for (const [n, id] of cells.entries())
        await ds.query(
          `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code, is_occupied) VALUES ($1,$2,$3,$4,$5,true)`,
          [id, tenantId, warehouse, zoneId, `C${n}`],
        );
      await ds.query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active) VALUES ($1,$2,$3,'x','A','B','WORKER',true)`,
        [userId, tenantId, `${userId}@example.test`],
      );
      await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'S','S')`, [
        productId,
        tenantId,
      ]);
      await ds.query(
        `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity, expiry_date)
         VALUES ($1,$3,$4,$5,$6,70,10,NULL), ($2,$3,$4,$5,$7,10,0,(NOW() AT TIME ZONE 'UTC')::date - 2)`,
        [items[0], items[1], tenantId, warehouse, productId, cells[0], cells[1]],
      );
      await ds.query(
        `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,'K-1','OUTBOUND','PICKED')`,
        [orderId, tenantId, warehouse],
      );
      for (const id of lines)
        await ds.query(
          `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,$4,9)`,
          [id, tenantId, orderId, productId],
        );
    });

    it('counts a wrong line once, whatever is wrong with it, and only among the picked lines', async () => {
      const service = new AnalyticsService(ds);
      const accuracy = async () => {
        const p = await service.getPerformance(tenantId, warehouse);
        return [p.wrongLines, p.pickedLines, p.pickAccuracyPct];
      };
      expect(await accuracy()).toEqual([0, 0, null]);
      for (const line of lines.slice(0, 3)) await pick(line, 1);
      await pick(lines[0], 2); // the same line picked in two goes
      await pick(lines[3], 40); // before the period
      expect(await accuracy()).toEqual([0, 3, 100]);
      await mistake(lines[0], 'WRONG_LOT');
      await mistake(lines[0], 'SHORTAGE');
      await mistake(lines[3], 'MIX_UP');
      expect(await accuracy()).toEqual([1, 3, 66.66]);
      await expect(mistake(lines[0], 'SHORTAGE')).rejects.toThrow('uq_pick_errors_line_type');
    });

    it('counts turnover, staff load and replenishment in time', async () => {
      // Stock now 80. A month ago: 80 - 50 + 30 + 10 + 10 = 80, so the average is 80 and 30 / 80 = 0.375.
      await move('INBOUND', 50, 48);
      await move('OUTBOUND', 30, 24);
      await move('DAMAGED', 10, 24);
      await move('ADJUSTMENT', 10, 24, 'before=20;after=10;reason=x');
      await move('TRANSFER', 500, 24);
      await move('OUTBOUND', 500, 24 * 40);
      // A shift of 4 hours: work 0-1 h and 0.5-2 h overlap (2 h), one more hour lies outside the shift.
      await ds.query(
        `INSERT INTO employee_shifts (tenant_id, user_id, warehouse_id, starts_at, ends_at) VALUES ($1,$2,$3,$4,$5)`,
        [tenantId, userId, warehouse, ago(30), ago(26)],
      );
      await work('REPLENISH', 'COMPLETED', 30, 29, 28); // in time
      await work('REPLENISH', 'COMPLETED', 29.5, 28, 29); // late
      await work('REPLENISH', 'COMPLETED', 25, 24); // no due time
      await work('REPLENISH', 'FAILED', 25, 24, 20);
      await work('REPLENISH', 'COMPLETED', 200, 180, 170); // 20 h: left open, says nothing about speed

      const service = new AnalyticsService(ds);
      expect(await service.getPerformance(tenantId, warehouse)).toMatchObject({
        stockTurnover: 0.38,
        staffLoadPct: 50,
        replenishment: { completed: 4, avgMinutes: 70, medianMinutes: 60, onTimePct: 50 },
      });
      expect(await service.getWarehouseUtilization(tenantId, warehouse)).toEqual({
        totalCells: 4,
        occupiedCells: 2,
        utilizationPct: 50,
      });
      expect(await service.getInventorySummary(tenantId, warehouse)).toMatchObject({
        totalUnits: 80,
        reservedUnits: 10,
        availableUnits: 70,
        expiredUnits: 10,
      });
    });

    it('measures an employee by the rules of the card', async () => {
      const service = new AnalyticsService(ds);
      const kpi = (from: string, to?: string) =>
        service.getEmployeeKpi(tenantId, userId, from, to, null);
      const from = ago(24 * 30).toISOString();
      // Three timed tasks are too few to speak about speed.
      expect(await kpi(from)).toMatchObject({
        tasksCompleted: 4,
        tasksFailed: 1,
        accuracyRate: 80,
        avgCompletionMinutes: null,
        medianCompletionMinutes: null,
      });
      await work('PICK', 'COMPLETED', 25, 24.5);
      await work('PICK', 'COMPLETED', 25, 23);
      // 60, 90, 60, 30, 120 minutes; the 100 hours of waiting before the start are not work.
      expect(await kpi(from)).toMatchObject({
        avgCompletionMinutes: 72,
        medianCompletionMinutes: 60,
        byType: { PICK: 2, REPLENISH: 4 },
      });
      // A bare day is a whole day, its last hours included.
      const [{ day }] = await ds.query(
        `SELECT to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day FROM tasks
         WHERE warehouse_id = $1 AND completed_at < NOW() - INTERVAL '100 hours'`,
        [warehouse],
      );
      expect(await kpi(day, day)).toMatchObject({ tasksCompleted: 1 });
      await expect(kpi('yesterday')).rejects.toMatchObject({ status: 422 });
    });
  });
});
