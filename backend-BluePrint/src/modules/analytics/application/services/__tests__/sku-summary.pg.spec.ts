interface PgClient {
  connect(): Promise<void>;
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: object) => PgClient };

/** Isolated test database only. Settings come from the environment; there are no defaults. */
const REQUIRED_PG_ENV = [
  'STOCK_PG_PORT',
  'STOCK_PG_DATABASE',
  'STOCK_PG_USER',
  'STOCK_PG_PASSWORD',
] as const;
if (process.env.RUN_STOCK_PG === '1') {
  for (const key of REQUIRED_PG_ENV) {
    if (!process.env[key]) throw new Error(`${key} is required when RUN_STOCK_PG=1`);
  }
  if (!process.env.STOCK_PG_DATABASE!.endsWith('_test')) {
    throw new Error('STOCK_PG_DATABASE must be a test database (name ends with _test)');
  }
}
const DB = {
  host: '127.0.0.1',
  port: Number(process.env.STOCK_PG_PORT),
  database: process.env.STOCK_PG_DATABASE!,
  user: process.env.STOCK_PG_USER!,
  password: process.env.STOCK_PG_PASSWORD!,
};

const TENANT = '00000000-0000-4000-8000-000000000181';
const WAREHOUSE = '00000000-0000-4000-8000-000000000182';
const SKU_A = '00000000-0000-4000-8000-000000000183';
const SKU_B = '00000000-0000-4000-8000-000000000184';

const SUMMARY_SQL = `
  SELECT
    COUNT(*) AS total_skus,
    COALESCE(SUM(qty), 0) AS total_units,
    COUNT(*) FILTER (WHERE qty <> 0 AND qty <= min_stock AND min_stock > 0) AS low_stock_count,
    COUNT(*) FILTER (WHERE qty = 0) AS out_of_stock_count
  FROM (
    SELECT ii.product_id, SUM(ii.quantity) AS qty, MAX(p.min_stock_level) AS min_stock
    FROM inventory_items ii
    JOIN products p ON p.id = ii.product_id AND p.tenant_id = $1
    WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2
    GROUP BY ii.product_id
  ) sku
`;

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres sku summary', () => {
  let client: PgClient;

  beforeAll(async () => {
    if (!DB.database.endsWith('_test')) throw new Error('refusing a non-test database');
    client = new Client({ ...DB, connectionTimeoutMillis: 3000 });
    await client.connect();
    const who = await client.query('SELECT current_database() AS db');
    if (who.rows[0].db !== DB.database) throw new Error(`connected to ${String(who.rows[0].db)}`);
    await client.query('DROP SCHEMA IF EXISTS bp18 CASCADE');
    await client.query('CREATE SCHEMA bp18');
    await client.query('SET search_path TO bp18');
    await client.query(`CREATE TABLE products (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      min_stock_level integer NOT NULL
    )`);
    await client.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      warehouse_id uuid NOT NULL,
      product_id uuid NOT NULL,
      quantity integer NOT NULL
    )`);
    await client.query(
      `INSERT INTO products (id, tenant_id, min_stock_level) VALUES ($1, $2, 10), ($3, $2, 1)`,
      [SKU_A, TENANT, SKU_B],
    );
    await client.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity) VALUES
        ('00000000-0000-4000-8000-000000000185', $1, $2, $3, 3),
        ('00000000-0000-4000-8000-000000000186', $1, $2, $3, 2),
        ('00000000-0000-4000-8000-000000000187', $1, $2, $4, 0)`,
      [TENANT, WAREHOUSE, SKU_A, SKU_B],
    );
  });

  afterAll(async () => {
    if (!client) return;
    await client.query('DROP SCHEMA IF EXISTS bp18 CASCADE');
    await client.end();
  });

  it('counts one low SKU across two cells and one zero SKU', async () => {
    const rows = await client.query(SUMMARY_SQL, [TENANT, WAREHOUSE]);
    expect(rows.rows[0]).toEqual({
      total_skus: '2',
      total_units: '5',
      low_stock_count: '1',
      out_of_stock_count: '1',
    });
  });
});
