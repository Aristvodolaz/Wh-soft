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
    for (const table of ['tasks', 'orders', 'warehouses'])
      await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await ds.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await ds.destroy();
  });

  it('gives no numbers for an empty warehouse', async () => {
    expect(await new AnalyticsService(ds).getPerformance(tenantId, warehouseId)).toMatchObject({
      pickAccuracyPct: null,
      medianOrderHours: null,
      shippedDay: 0,
      loading: { open: 0, completed: 0, avgMinutes: null, avgVolumePct: null },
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
      pickAccuracyPct: 75,
      picksCompleted: 3,
      picksFailed: 1,
      shippedDay: 1,
      shippedMonth: 3,
      medianOrderHours: 10,
      replenishment: { open: 1, completed: 0, avgMinutes: null },
      slotting: { open: 0, completed: 1, avgMinutes: 20, savedTravelM: 120 },
      loading: { open: 0, completed: 2, avgMinutes: 20, avgVolumePct: 55.5 },
    });
    expect(await service.getPerformance(randomUUID(), warehouseId)).toMatchObject({
      picksCompleted: 0,
      shippedMonth: 0,
    });
  });
});
