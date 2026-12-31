// Fills a migrated, EMPTY local test database with the dataset of docs/MEASUREMENTS_2026-12-24.md for measure.cjs:
// 5 000 products and stock rows, 10 000 orders, 20 500 tasks, 100 000 movements, 50 users.
//   DB_HOST=127.0.0.1 DB_PORT=… DB_USER=… DB_PASSWORD=… DB_NAME=…test… MEASURE_PASSWORD=… node scripts/dev/measure-seed.cjs
// Prints the MEASURE_TENANT and MEASURE_WAREHOUSE values that measure.cjs needs.
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, MEASURE_PASSWORD } = process.env;
if (!['127.0.0.1', 'localhost'].includes(DB_HOST)) throw new Error('Only a local database may be filled');
if (!/test/.test(DB_NAME ?? '')) throw new Error('DB_NAME must contain "test"');
if (!MEASURE_PASSWORD) throw new Error('Set MEASURE_PASSWORD');

(async () => {
  const db = new Client({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, database: DB_NAME,
    options: '-c app.system=on' }); // row-level security: fills a new organisation
  await db.connect();
  if ((await db.query('SELECT 1 FROM tenants LIMIT 1')).rowCount) throw new Error('The database is not empty');
  await db.query('BEGIN');
  const one = async (sql, args) => (await db.query(sql, args)).rows[0].id;
  const t = await one(`INSERT INTO tenants (name, slug, plan, max_users, max_warehouses, operational_profile, subscription_status, activated_at)
    VALUES ('Perf', 'perf', 'ENTERPRISE', 1000, 10, 'WMS', 'ACTIVE', now()) RETURNING id`);
  const w = await one(`INSERT INTO warehouses (tenant_id, name, code) VALUES ($1, 'Perf', 'PERF') RETURNING id`, [t]);
  const z = await one(`INSERT INTO zones (tenant_id, warehouse_id, name, code, type) VALUES ($1, $2, 'A', 'A', 'STORAGE') RETURNING id`, [t, w]);
  const hash = await bcrypt.hash(MEASURE_PASSWORD, 10);
  await db.query(`INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role)
    SELECT $1, 'perf-' || n || '@blueprint.com', $2, 'Perf', n::text, (CASE WHEN n <= 20 THEN 'MANAGER' ELSE 'WORKER' END)::user_role_enum
    FROM generate_series(1, 50) n`, [t, hash]);
  await db.query(`INSERT INTO cells (tenant_id, warehouse_id, zone_id, code, barcode, aisle, bay, level, position, max_weight, max_volume, is_occupied)
    SELECT $1, $2, $3, 'A-' || n, 'CELL-' || n, (n / 200)::text, (n / 20 % 10)::text, (n / 5 % 4)::text, (n % 5)::text, 1000, 10, true
    FROM generate_series(1, 5000) n`, [t, w, z]);
  await db.query(`INSERT INTO products (tenant_id, sku, name, barcode, weight, volume, min_stock_level, reorder_point, created_at)
    SELECT $1, 'SKU-' || n, 'Товар ' || n, '460' || lpad(n::text, 10, '0'), 1 + n % 10, 0.01, 10, 20, now() - n * interval '1 minute'
    FROM generate_series(1, 5000) n`, [t]);
  await db.query(`INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number, created_at)
    SELECT $1, $2, p.id, c.id, 100, 'LOT-1', p.created_at
    FROM products p JOIN cells c ON c.tenant_id = p.tenant_id AND c.code = 'A-' || substr(p.sku, 5) WHERE p.tenant_id = $1`, [t, w]);
  await db.query(`INSERT INTO orders (tenant_id, warehouse_id, order_number, type, status, customer_name, created_at, confirmed_at, shipped_at)
    SELECT $1, $2, 'PERF-' || n, 'OUTBOUND', (ARRAY['DRAFT','CONFIRMED','IN_PICKING','SHIPPED'])[1 + n % 4]::order_status_enum, 'Клиент ' || n % 300,
           now() - n * interval '9 minutes', now() - n * interval '9 minutes',
           CASE WHEN n % 4 = 3 THEN now() - n * interval '9 minutes' + interval '3 minutes' END
    FROM generate_series(1, 10000) n`, [t, w]);
  await db.query(`INSERT INTO order_items (tenant_id, order_id, product_id, requested_quantity)
    SELECT $1, o.id, p.id, 5 FROM orders o JOIN products p ON p.tenant_id = o.tenant_id
      AND p.sku = 'SKU-' || (1 + substr(o.order_number, 6)::int % 5000) WHERE o.tenant_id = $1`, [t]);
  await db.query(`INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, assigned_to, assigned_at, started_at, completed_at, created_at)
    SELECT $1, $2, 'PICK', (CASE WHEN n % 20 = 0 THEN 'ASSIGNED' ELSE 'COMPLETED' END)::task_status_enum, 'Отбор ' || n, u.id, at, at,
           CASE WHEN n % 20 <> 0 THEN at + interval '4 minutes' END, at
    FROM generate_series(1, 20000) n CROSS JOIN LATERAL (SELECT now() - n * interval '5 minutes' AS at) d
    JOIN users u ON u.tenant_id = $1 AND u.email = 'perf-' || (21 + n / 20 % 29) || '@blueprint.com'`, [t, w]);
  await db.query(`INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, assigned_to, assigned_at)
    SELECT $1, $2, 'INSPECT', 'ASSIGNED', 'Проверка ' || n, u.id, now()
    FROM generate_series(1, 500) n JOIN users u ON u.tenant_id = $1 AND u.email = 'perf-50@blueprint.com'`, [t, w]);
  await db.query(`INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, completed_at, created_at)
    SELECT $1, $2, i.product_id, i.id, (CASE WHEN n % 3 = 0 THEN 'INBOUND' ELSE 'OUTBOUND' END)::movement_type_enum, 'COMPLETED', 1 + n % 9, at, at
    FROM generate_series(1, 100000) n CROSS JOIN LATERAL (SELECT now() - n * interval '78 seconds' AS at) d
    JOIN products p ON p.tenant_id = $1 AND p.sku = 'SKU-' || (1 + n % 5000)
    JOIN inventory_items i ON i.tenant_id = $1 AND i.product_id = p.id`, [t, w]);
  await db.query('COMMIT');
  await db.query('VACUUM ANALYZE');
  await db.end();
  console.log(`MEASURE_TENANT=perf MEASURE_WAREHOUSE=${w}`);
})().catch((error) => { console.error(error.message); process.exit(1); });
