import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { REPORT_KINDS, ReportsService } from './reports.service';

/** Reports on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('reports (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let reports: ReportsService;
  const [tenantId, warehouseId, productId, itemId, userId, zoneId, cellId, orderId, lineId] =
    Array.from({ length: 9 }, () => randomUUID());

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
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity, lot_number, expiry_date)
       VALUES ($1,$2,$3,$4,$5,10,3,'L-1','2026-03-31')`,
      [itemId, tenantId, warehouseId, productId, cellId],
    );
    await ds.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status, created_at) VALUES ($1,$2,$3,'N-1','OUTBOUND','CONFIRMED','2026-03-10T09:00:00Z')`,
      [orderId, tenantId, warehouseId],
    );
    await ds.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity) VALUES ($4,$1,$2,$3,5)`,
      [tenantId, orderId, productId, lineId],
    );
    const at = '2026-03-10T09:15:00Z';
    // Partly accepted, the rest refused, the line closed with a shortage; then one unit too many.
    for (const [accepted, discrepancy, closes, note] of [
      [3, 2, false, null],
      [0, 2, false, 'мятая коробка'],
      [1, 1, true, null],
      [6, -1, false, null],
    ])
      await ds.query(
        `INSERT INTO inbound_receipts (id, tenant_id, order_id, order_item_id, inventory_item_id, expected_quantity, accepted, discrepancy, closes_line, note, performed_by, created_at)
         VALUES (gen_random_uuid(),$1,$2,$3,CASE WHEN $5 > 0 THEN $4::uuid END,5,$5,$6,$7,$8,$9,$10)`,
        [
          tenantId,
          orderId,
          lineId,
          itemId,
          accepted,
          discrepancy,
          closes,
          note,
          userId,
          `2026-03-10T09:${Number(accepted) + 10}:00Z`,
        ],
      );
    await ds.query(
      `INSERT INTO order_shipments (id, tenant_id, order_id, deducted, partial, created_at) VALUES (gen_random_uuid(),$1,$2,2,true,$3)`,
      [tenantId, orderId, at],
    );
    await ds.query(
      `INSERT INTO stock_counts (id, tenant_id, warehouse_id, status, created_by, created_at) VALUES ($1,$2,$3,'OPEN',$4,$5)`,
      [orderId, tenantId, warehouseId, userId, at],
    );
    await ds.query(
      `INSERT INTO stock_count_lines (tenant_id, count_id, inventory_item_id, cell_id, expected_quantity, counted_quantity, counted_by, counted_at)
       VALUES ($1,$2,$3,$4,10,8,$5,$6)`,
      [tenantId, orderId, itemId, cellId, userId, at],
    );
    await ds.query(
      `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, cell_id, lot_number, quantity, barcode, created_at)
       VALUES ($1,$2,$1,$3,$4,$5,'L-1',4,'S-1',$6)`,
      [orderId, tenantId, lineId, itemId, cellId, at],
    );
    await ds.query(
      `INSERT INTO pick_errors (tenant_id, order_id, order_item_id, pick_id, type, stage, quantity, note, registered_by, created_at)
       VALUES ($1,$2,$3,$2,'WRONG_LOT','AFTER_SHIPMENT',1,'=1+1',$4,'2026-03-10T20:00:00Z')`,
      [tenantId, orderId, lineId, userId],
    );
    await ds.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, quantity, assigned_to, started_at, completed_at, due_at, metadata)
       VALUES ($1,$2,'TRANSFER','COMPLETED','Переместить S-1',4,$3,'2026-03-10T09:00:00Z','2026-03-10T09:10:00Z','2026-03-10T10:00:00Z',$4)`,
      [
        tenantId,
        warehouseId,
        userId,
        JSON.stringify({ source: 'dynamic-slotting', savedTravelM: 12.34 }),
      ],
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
      'stock_counts',
      'order_shipments',
      'order_picks',
      'inbound_receipts',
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
      ['S-1', 'Кофе', 'Зона A', 'A-1', 'L-1', '31.03.2026', 10, 3, 7],
    ]);
    expect((await get('orders')).rows).toEqual([
      ['N-1', 'Исходящий', 'Подтверждён', null, '10.03.2026 12:00', null, null, 1, 5, 0],
    ]);
    const goods = ['S-1', 'Кофе'];
    const lot = ['L-1', null, '31.03.2026'];
    expect((await get('receipts')).rows).toEqual([
      ['10.03.2026 12:16', 'N-1', null, ...goods, 5, 6, 'Излишек', 0, 1, ...lot, null, 'Анна К'],
      [
        '10.03.2026 12:13',
        'N-1',
        null,
        ...goods,
        5,
        3,
        'Принято частично',
        2,
        0,
        ...lot,
        null,
        'Анна К',
      ],
      [
        '10.03.2026 12:11',
        'N-1',
        null,
        ...goods,
        5,
        1,
        'Закрыто с недостачей',
        1,
        0,
        ...lot,
        null,
        'Анна К',
      ],
      [
        '10.03.2026 12:10',
        'N-1',
        null,
        ...goods,
        5,
        0,
        'Отказ',
        2,
        0,
        null,
        null,
        null,
        'мятая коробка',
        'Анна К',
      ],
    ]);
    const at = '10.03.2026 12:15';
    expect((await get('shipments')).rows).toEqual([
      [at, 'N-1', null, 2, 'Частичная', 5, 0, 'Подтверждён', null],
    ]);
    expect((await get('counts')).rows).toEqual([
      [at, 'Открыта', null, 'Зона A', 'A-1', ...goods, 'L-1', null, 10, 8, -2, 'Анна К', at],
    ]);
    expect((await get('pick-errors')).rows).toEqual([
      [
        '10.03.2026 23:00',
        'N-1',
        ...goods,
        'Неверная партия',
        'После отгрузки',
        1,
        4,
        at,
        'A-1',
        'L-1',
        '=1+1',
        'Анна К',
      ],
    ]);
    expect((await get('optimization')).rows).toEqual([
      [
        '10.03.2026 12:10',
        'Размещение',
        'Переместить S-1',
        'Выполнено',
        4,
        '10.03.2026 13:00',
        'Да',
        10,
        12.3,
        null,
        'Анна К',
      ],
    ]);
    // Three timed tasks are too few for an average.
    expect((await get('employees')).rows).toEqual([['Анна К', 3, 1, 75, null, null]]);
    expect((await get('kpi')).rows).toEqual([
      ['Создано заказов', 1, 'шт.'],
      ['Отгружено заказов', 0, 'шт.'],
      ['Среднее время от подтверждения до отгрузки', 'нет данных', 'ч'],
      ['Медиана от подтверждения до отгрузки', 'нет данных', 'ч'],
      ['Отобрано строк заказов', 1, 'шт.'],
      ['Из них с ошибкой комплектации', 1, 'шт.'],
      ['Точность комплектации', 0, '%'],
      ['Успешность заданий на сборку', 66.7, '%'],
      ['Выполнено заданий', 3, 'шт.'],
      ['Сорвано заданий', 1, 'шт.'],
      ['Загрузка персонала в сменах', 'нет данных', '%'],
      ['Выполнено пополнений', 0, 'шт.'],
      ['Пополнено до расчётного опустошения', 'нет данных', '%'],
      ['Выполнено перемещений по плану размещения', 1, 'шт.'],
      ['Расчётная экономия пробега', 12, 'м'],
      ['Выполнено погрузок', 0, 'шт.'],
      ['Средний занятый объём кузова', 'нет данных', '%'],
      ['Принято товара', 0, 'ед.'],
      ['Отпущено товара', 0, 'ед.'],
      ['Оборачиваемость запасов за период', 0, 'раз'],
      ['Занято ячеек сейчас', 100, '%'],
      ['Остаток сейчас', 10, 'ед.'],
      ['В резерве сейчас', 3, 'ед.'],
      ['Доступно сейчас', 7, 'ед.'],
      ['Просрочено сейчас', 10, 'ед.'],
    ]);
    // No picked lines is "no data", not 100 %.
    const empty = await reports.build(tenantId, warehouseId, 'kpi', '2026-03-11', '2026-03-11');
    expect(empty.rows[6]).toEqual(['Точность комплектации', 'нет данных', '%']);
    for (const kind of REPORT_KINDS) {
      const { header, rows, dates, timeZone, generatedAt } = await get(kind);
      expect(timeZone).toBe('Europe/Moscow');
      expect(generatedAt).toMatch(/^\d\d\.\d\d\.\d{4} \d\d:\d\d$/);
      for (const row of rows) {
        expect(row).toHaveLength(header.length);
        for (const i of dates)
          expect(row[i] ?? '01.01.2026').toMatch(/^\d\d\.\d\d\.\d{4}( \d\d:\d\d)?$/);
      }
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

  it('shows the direction of an adjustment', async () => {
    for (const [before, after, day] of [
      [10, 7, 20],
      [7, 9, 21],
    ])
      await ds.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, notes, completed_at)
         VALUES ($1,$2,$3,$4,'ADJUSTMENT','COMPLETED',$5,$6,$7)`,
        [
          tenantId,
          warehouseId,
          productId,
          itemId,
          Math.abs(after - before),
          `before=${before};after=${after};reason=x`,
          `2026-03-${day}T09:00:00Z`,
        ],
      );
    const { rows } = await reports.build(
      tenantId,
      warehouseId,
      'movements',
      '2026-03-20',
      '2026-03-21',
    );
    expect(rows.map((r) => r[4])).toEqual([2, -3]);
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
