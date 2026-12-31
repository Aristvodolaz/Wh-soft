import { applyPlace, applyReceipt } from './receive-stock';
import { Sql } from './stock-move';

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

const TENANT = '00000000-0000-4000-8000-0000000000a1';
const WAREHOUSE = '00000000-0000-4000-8000-0000000000b1';
const PRODUCT = '00000000-0000-4000-8000-0000000000e1';
const CELL_OK = '00000000-0000-4000-8000-0000000000c1';
const CELL_TIGHT = '00000000-0000-4000-8000-0000000000c2';
const ORDER = '00000000-0000-4000-8000-0000000000f1';
const LINE = '00000000-0000-4000-8000-0000000000d1';
const COMMAND = '00000000-0000-4000-8000-000000000091';
const USER = '00000000-0000-4000-8000-0000000000aa';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text, params) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres inbound receipt', () => {
  let db: PgClient | null = null;

  beforeAll(async () => {
    if (!DB.database.endsWith('_test')) return;
    const client = new Client({ ...DB, connectionTimeoutMillis: 1000 });
    try {
      await client.connect();
    } catch {
      return;
    }
    db = client;
    await db.query('DROP SCHEMA IF EXISTS bp10 CASCADE');
    await db.query('CREATE SCHEMA bp10');
    await db.query('SET search_path TO bp10');
    await db.query(`CREATE TABLE products (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, is_active boolean NOT NULL,
      weight numeric, volume numeric, attributes jsonb)`);
    await db.query(`CREATE TABLE cells (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
      is_active boolean NOT NULL, is_occupied boolean NOT NULL DEFAULT false, max_weight numeric, max_volume numeric,
      code varchar, length_cm numeric, width_cm numeric, height_cm numeric)`);
    await db.query(`CREATE TABLE orders (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
      type varchar NOT NULL, status varchar NOT NULL, delivered_at timestamptz, updated_at timestamptz)`);
    await db.query(`CREATE TABLE order_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, product_id uuid NOT NULL,
      requested_quantity int NOT NULL)`);
    await db.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      cell_id uuid, quantity int NOT NULL, reserved_quantity int NOT NULL DEFAULT 0,
      lot_number varchar, serial_number varchar, expiry_date date)`);
    await db.query(`CREATE UNIQUE INDEX uq_inventory_stock_identity ON inventory_items (
      tenant_id, warehouse_id, product_id,
      COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
      COALESCE(lot_number, ''), COALESCE(serial_number, ''), COALESCE(expiry_date, DATE '0001-01-01'))`);
    await db.query(`CREATE TABLE inventory_movements (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, from_cell_id uuid, to_cell_id uuid, reference varchar, type varchar NOT NULL, status varchar NOT NULL,
      quantity int NOT NULL, performed_by uuid, completed_at timestamptz,
      lot_number varchar, serial_number varchar, expiry_date date)`);
    await db.query(`CREATE TABLE inbound_receipts (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, order_item_id uuid NOT NULL,
      inventory_item_id uuid, expected_quantity int NOT NULL, accepted int NOT NULL, discrepancy int NOT NULL,
      closes_line boolean NOT NULL DEFAULT false, performed_by uuid, note text, created_at timestamptz DEFAULT now())`);
    await db.query(
      `INSERT INTO products (id, tenant_id, is_active, weight, volume) VALUES ($1,$2,true,1,1)`,
      [PRODUCT, TENANT],
    );
    await db.query(
      `INSERT INTO cells (id, tenant_id, warehouse_id, is_active, max_weight, max_volume) VALUES
       ($1,$2,$3,true,10,10), ($4,$2,$3,true,1,1)`,
      [CELL_OK, TENANT, WAREHOUSE, CELL_TIGHT],
    );
    await db.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, type, status) VALUES ($1,$2,$3,'INBOUND','DRAFT')`,
      [ORDER, TENANT, WAREHOUSE],
    );
    await db.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,$4,10)`,
      [LINE, TENANT, ORDER, PRODUCT],
    );
  }, 15000);

  afterAll(async () => {
    if (!db) return;
    await db.query('DROP SCHEMA IF EXISTS bp10 CASCADE');
    await db.end();
  });

  function needDb(): PgClient {
    if (!db) throw new Error('PostgreSQL test database is not available');
    return db;
  }

  it('receives 8 of 10 once, then places them without changing the total', async () => {
    const client = needDb();
    const receipt = {
      commandId: COMMAND,
      tenantId: TENANT,
      orderId: ORDER,
      orderItemId: LINE,
      warehouseId: WAREHOUSE,
      actualQuantity: 8,
      lotNumber: 'LOT-1',
      expiryDate: '2026-12-01',
      performedBy: USER,
    };
    await expect(applyReceipt(sqlOf(client), receipt)).rejects.toThrow(/Confirm the supply/);
    await client.query(`UPDATE orders SET status = 'CONFIRMED' WHERE id = $1`, [ORDER]);

    const first = await applyReceipt(sqlOf(client), receipt);
    expect(first).toMatchObject({ expected: 10, received: 8, accepted: 8, discrepancy: 2 });
    const stock = await client.query(
      `SELECT quantity, lot_number, expiry_date::text AS expiry FROM inventory_items WHERE tenant_id = $1`,
      [TENANT],
    );
    expect(stock.rows).toHaveLength(1);
    expect(Number(stock.rows[0].quantity)).toBe(8);
    expect(stock.rows[0].lot_number).toBe('LOT-1');
    const movements = await client.query(`SELECT type, quantity FROM inventory_movements`);
    expect(movements.rows).toEqual([{ type: 'INBOUND', quantity: 8 }]);

    const repeat = await applyReceipt(sqlOf(client), receipt);
    expect(repeat.accepted).toBe(0);
    expect(repeat.discrepancy).toBe(2);
    const afterRepeat = await client.query(
      `SELECT COALESCE(SUM(quantity),0)::int AS n FROM inventory_items`,
    );
    expect(Number(afterRepeat.rows[0].n)).toBe(8);

    const itemId = String(first.inventoryItemId);
    await expect(
      applyPlace(sqlOf(client), {
        tenantId: TENANT,
        warehouseId: WAREHOUSE,
        inventoryItemId: itemId,
        cellId: CELL_TIGHT,
        performedBy: USER,
      }),
    ).rejects.toThrow(/weight capacity/);
    const placed = await applyPlace(sqlOf(client), {
      tenantId: TENANT,
      warehouseId: WAREHOUSE,
      inventoryItemId: itemId,
      cellId: CELL_OK,
      performedBy: USER,
    });
    expect(placed).toEqual({ quantity: 8, cellId: CELL_OK });
    const kept = await client.query(`SELECT quantity, cell_id FROM inventory_items WHERE id = $1`, [
      itemId,
    ]);
    expect(Number(kept.rows[0].quantity)).toBe(8);
    expect(kept.rows[0].cell_id).toBe(CELL_OK);

    // The placement is in the history once: placing the row again into its own cell moves nothing.
    await applyPlace(sqlOf(client), {
      tenantId: TENANT,
      warehouseId: WAREHOUSE,
      inventoryItemId: itemId,
      cellId: CELL_OK,
      performedBy: USER,
    });
    const history = await client.query(
      `SELECT type, quantity, from_cell_id, to_cell_id FROM inventory_movements WHERE type = 'TRANSFER'`,
    );
    expect(history.rows).toEqual([
      { type: 'TRANSFER', quantity: 8, from_cell_id: null, to_cell_id: CELL_OK },
    ]);
  });
});
