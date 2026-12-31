import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { AnalyticsService } from '../../modules/analytics/application/services/analytics.service';
import { WorkforceService } from '../../modules/optimization/application/services/workforce.service';
import { MicroAnalysisService } from '../../modules/organization/application/micro-analysis.service';
import { OrganizationService } from '../../modules/organization/application/organization.service';

/** Days of the organization on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

// 26 hours apart: whatever the time is now, these two never share a date, so at least one differs from the server.
describePg.each(['Pacific/Kiritimati', 'Etc/GMT+12'])('days of an organization in %s', (zone) => {
  let ds: DataSource;
  const [tenantId, warehouseId, productId, userId, lotId] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );
  const start = (unit: string) =>
    `(date_trunc('${unit}', NOW() AT TIME ZONE '${zone}') AT TIME ZONE '${zone}')`;
  const [midnight, monday] = [start('day'), start('week')];

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test')) {
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    }
    ds = await new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [resolve(__dirname, '../../**/*.entity.ts')],
    }).initialize();
    await ds.query(
      `INSERT INTO tenants (id, name, slug, time_zone) VALUES ($1::uuid,'Zone',$2,$3)`,
      [tenantId, `zone-${tenantId}`, zone],
    );
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      warehouseId,
      tenantId,
    ]);
    await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'Z','Z')`, [
      productId,
      tenantId,
    ]);
    await ds.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity) VALUES ($1,$2,$3,$4,1)`,
      [lotId, tenantId, warehouseId, productId],
    );
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1,$2,$3,'Z','Z','WORKER')`,
      [userId, tenantId, `${userId}@example.test`],
    );
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const table of [
      'tasks',
      'inventory_movements',
      'inventory_items',
      'products',
      'users',
      'warehouses',
    ])
      await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await ds.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await ds.destroy();
  });

  it('counts tasks of the local day and plans the staff from it', async () => {
    for (const [created, due] of [
      [midnight, `${midnight} + interval '30 minutes'`],
      [`${midnight} - interval '1 second'`, `${midnight} + interval '24 hours 30 minutes'`],
    ])
      await ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, quantity, created_at, due_at)
         VALUES ($1,$2,'PICK','PENDING','Сборка',10, ${created}, ${due})`,
        [tenantId, warehouseId],
      );
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());

    const summary = await new AnalyticsService(ds).getTasksSummary(tenantId, warehouseId);
    expect(summary.todayTotal).toBe(1);
    const { days } = await new WorkforceService(ds).forecast(tenantId, warehouseId);
    expect(days[0].day).toBe(today);
    expect(days.slice(0, 2).map((d) => d.tasks)).toEqual([1, 1]);
  });

  it('splits the weekly analysis at the local Monday', async () => {
    for (const [at, quantity] of [
      [monday, 3],
      [`${monday} - interval '1 second'`, 5],
    ])
      await ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, performed_by, created_at)
         VALUES ($1,$2,$3,$6,'OUTBOUND','COMPLETED',$4,$5, ${at})`,
        [tenantId, warehouseId, productId, quantity, userId, lotId],
      );
    const organization = {
      assertCapability: async () => undefined,
    } as unknown as OrganizationService;
    const query = jest.spyOn(ds, 'query');
    await new MicroAnalysisService(ds, organization).abcXyz(tenantId);
    const rows = (await query.mock.results[0].value) as Array<{ wk: number; qty: number }>;
    expect(rows.map((r) => [r.wk, r.qty]).sort()).toEqual([
      [0, 3],
      [1, 5],
    ]);
  });
});
