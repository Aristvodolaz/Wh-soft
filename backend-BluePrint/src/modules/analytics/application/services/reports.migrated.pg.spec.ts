import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { REPORT_KINDS, ReportsService } from './reports.service';

/** Reports on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('reports (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let reports: ReportsService;
  const [tenantId, warehouseId, productId, itemId, userId, zoneId, cellId, orderId] = Array.from(
    { length: 8 },
    () => randomUUID(),
  );

  const movement = (at: string) =>
    ds.query(
      `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, to_cell_id, type, status, quantity, performed_by, completed_at)
       VALUES ($1,$2,$3,$4,$5,'INBOUND','COMPLETED',4,$6,$7)`,
      [tenantId, warehouseId, productId, itemId, cellId, userId, at],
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
    reports = new ReportsService(ds);
    await ds.query(
      `INSERT INTO tenants (id, name, slug, time_zone) VALUES ($1::uuid,'R',$2,'Europe/Moscow')`,
      [tenantId, `rep-${tenantId}`],
    );
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      warehouseId,
      tenantId,
    ]);
    await ds.query(
      `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,$3,'Зона A','A','STORAGE')`,
      [zoneId, tenantId, warehouseId],
    );
    await ds.query(
      `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code) VALUES ($1,$2,$3,$4,'A-1')`,
      [cellId, tenantId, warehouseId, zoneId],
    );
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active) VALUES ($1,$2,$3,'x','Анна','К','WORKER',true)`,
      [userId, tenantId, `${userId}@example.test`],
    );
    await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'S-1','Кофе')`, [
      productId,
      tenantId,
    ]);
    await ds.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity) VALUES ($1,$2,$3,$4,$5,10,3)`,
      [itemId, tenantId, warehouseId, productId, cellId],
    );
    await ds.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status, created_at) VALUES ($1,$2,$3,'N-1','OUTBOUND','CONFIRMED','2026-03-10T09:00:00Z')`,
      [orderId, tenantId, warehouseId],
    );
    await ds.query(
      `INSERT INTO order_items (tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,5)`,
      [tenantId, orderId, productId],
    );
    for (const status of ['COMPLETED', 'COMPLETED', 'FAILED'])
      await ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, assigned_to, started_at, completed_at)
         VALUES ($1,$2,'PICK',$3::task_status_enum,'T',$4,'2026-03-10T09:00:00Z','2026-03-10T09:30:00Z')`,
        [tenantId, warehouseId, status, userId],
      );
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const table of [
      'tasks',
      'order_items',
      'orders',
      'inventory_movements',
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

  it('builds every report with a value per column, and nothing for another organization', async () => {
    const get = (kind: (typeof REPORT_KINDS)[number]) =>
      reports.build(tenantId, warehouseId, kind, '2026-03-10', '2026-03-10');
    expect((await get('stock')).rows).toEqual([
      ['S-1', 'Кофе', 'Зона A', 'A-1', null, null, 10, 3, 7],
    ]);
    expect((await get('orders')).rows).toEqual([
      ['N-1', 'Исходящий', 'Подтверждён', null, '10.03.2026 12:00', null, null, 1, 5, 0],
    ]);
    expect((await get('employees')).rows).toEqual([['Анна К', 2, 1, 66.7, 30]]);
    expect((await get('kpi')).rows).toEqual([
      ['Создано заказов', 1, 'шт.'],
      ['Отгружено заказов', 0, 'шт.'],
      ['Медиана от подтверждения до отгрузки', null, 'ч'],
      ['Точность сборки', 66.7, '%'],
      ['Выполнено заданий', 2, 'шт.'],
      ['Сорвано заданий', 1, 'шт.'],
      ['Выполнено пополнений', 0, 'шт.'],
      ['Выполнено погрузок', 0, 'шт.'],
      ['Принято товара', 0, 'ед.'],
      ['Отпущено товара', 0, 'ед.'],
    ]);
    for (const kind of REPORT_KINDS) {
      const { header, rows } = await get(kind);
      for (const row of rows) expect(row).toHaveLength(header.length);
      expect(
        (await reports.build(randomUUID(), warehouseId, kind, '2026-03-10', '2026-03-10')).rows,
      ).toEqual([]);
    }
  });

  it('counts whole days in the time zone of the organization', async () => {
    await movement('2026-03-09T20:59:00Z'); // 9 March 23:59 in Moscow
    await movement('2026-03-09T21:00:00Z'); // 10 March 00:00
    await movement('2026-03-10T20:59:00Z'); // 10 March 23:59
    await movement('2026-03-10T21:00:00Z'); // 11 March 00:00
    const { header, rows } = await reports.build(
      tenantId,
      warehouseId,
      'movements',
      '2026-03-10',
      '2026-03-10',
    );
    expect(rows.map((r) => r[0])).toEqual(['10.03.2026 23:59', '10.03.2026 00:00']);
    expect(rows[0]).toHaveLength(header.length);
    expect(rows[0].slice(1)).toEqual([
      'Приход',
      'S-1',
      'Кофе',
      4,
      null,
      null,
      'Зона A',
      'A-1',
      null,
      null,
      'Анна К',
    ]);
  });

  it('refuses a wrong period and a report that would be cut short', async () => {
    for (const [from, to] of [
      ['2026-03-11', '2026-03-10'],
      ['2026-02-31', '2026-03-10'],
      [undefined, undefined],
    ])
      await expect(
        reports.build(tenantId, warehouseId, 'movements', from, to),
      ).rejects.toMatchObject({ status: 422 });
    await expect(
      reports.build(tenantId, warehouseId, 'movements', '2026-03-01', '2026-03-31', 3),
    ).rejects.toMatchObject({ status: 422 });
  });
});
