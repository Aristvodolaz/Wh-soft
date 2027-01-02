import { applyPick, applyShip } from './fulfill-stock';
import { Sql } from '../../../inventory/application/services/stock-move';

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
const CELL = '00000000-0000-4000-8000-0000000000c1';
const STOCK = '00000000-0000-4000-8000-0000000000d1';
const ORDER = '00000000-0000-4000-8000-0000000000f1';
const LINE = '00000000-0000-4000-8000-0000000000f2';
const PICK = '00000000-0000-4000-8000-000000000091';
const SHIP = '00000000-0000-4000-8000-000000000092';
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

describePg('postgres pick and ship', () => {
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
    await db.query('DROP SCHEMA IF EXISTS bp11 CASCADE');
    await db.query('CREATE SCHEMA bp11');
    await db.query('SET search_path TO bp11');
    await db.query(`CREATE TABLE products (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, sku varchar NOT NULL, barcode varchar, is_active boolean NOT NULL,
      sku_trimmed text GENERATED ALWAYS AS (TRIM(sku)) STORED)`);
    await db.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      cell_id uuid, quantity int NOT NULL, reserved_quantity int NOT NULL DEFAULT 0, lot_number varchar,
      serial_number varchar, expiry_date date)`);
    await db.query(`CREATE TABLE orders (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
      type varchar NOT NULL, status varchar NOT NULL, shipped_at timestamptz, updated_at timestamptz)`);
    await db.query(`CREATE TABLE order_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, product_id uuid NOT NULL,
      requested_quantity int NOT NULL, allocated_quantity int NOT NULL DEFAULT 0, picked_quantity int NOT NULL DEFAULT 0,
      status varchar NOT NULL DEFAULT 'ALLOCATED')`);
    await db.query(`CREATE TABLE order_picks (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, order_item_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, cell_id uuid, lot_number varchar, quantity int NOT NULL, barcode varchar NOT NULL,
      shipped_quantity int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
    await db.query(`CREATE TABLE order_reservations (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, order_item_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, quantity int NOT NULL, released boolean NOT NULL DEFAULT false)`);
    await db.query(`CREATE TABLE order_shipments (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, deducted int NOT NULL, partial boolean NOT NULL)`);
    await db.query(`CREATE TABLE inventory_movements (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, from_cell_id uuid, type varchar NOT NULL, status varchar NOT NULL,
      quantity int NOT NULL, performed_by uuid, completed_at timestamptz,
      lot_number varchar, serial_number varchar, expiry_date date)`);
    await db.query(
      `INSERT INTO products (id, tenant_id, sku, barcode, is_active) VALUES ($1,$2,'SKU-1','EAN-1',true)`,
      [PRODUCT, TENANT],
    );
    await db.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity, lot_number)
       VALUES ($1,$2,$3,$4,$5,10,5,'LOT-1')`,
      [STOCK, TENANT, WAREHOUSE, PRODUCT, CELL],
    );
    await db.query(
      `INSERT INTO order_reservations (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, released)
       VALUES ('00000000-0000-4000-8000-000000000081',$1,$2,$3,$4,5,false)`,
      [TENANT, ORDER, LINE, STOCK],
    );
    await db.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, type, status) VALUES ($1,$2,$3,'OUTBOUND','IN_PICKING')`,
      [ORDER, TENANT, WAREHOUSE],
    );
    await db.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity, allocated_quantity, picked_quantity)
       VALUES ($1,$2,$3,$4,5,5,0)`,
      [LINE, TENANT, ORDER, PRODUCT],
    );
  }, 15000);

  afterAll(async () => {
    if (!db) return;
    await db.query('DROP SCHEMA IF EXISTS bp11 CASCADE');
    await db.end();
  });

  function needDb(): PgClient {
    if (!db) throw new Error('PostgreSQL test database is not available');
    return db;
  }

  it('keeps a partial pick after reload, refuses an incomplete ship, ships partially once, and keeps IN_PICKING', async () => {
    const client = needDb();
    await expect(
      applyPick(sqlOf(client), {
        commandId: '00000000-0000-4000-8000-000000000093',
        tenantId: TENANT,
        orderId: ORDER,
        barcode: 'UNKNOWN',
        quantity: 1,
        inventoryItemId: STOCK,
      }),
    ).rejects.toThrow(/Scan does not match/);

    const pick = await applyPick(sqlOf(client), {
      commandId: PICK,
      tenantId: TENANT,
      orderId: ORDER,
      orderItemId: LINE,
      barcode: 'SKU-1',
      quantity: 3,
      inventoryItemId: STOCK,
      cellId: CELL,
      lotNumber: 'LOT-1',
    });
    expect(pick).toMatchObject({ quantity: 3, pickedTotal: 3, cellId: CELL, lotNumber: 'LOT-1' });

    const reloaded = new Client(DB);
    await reloaded.connect();
    await reloaded.query('SET search_path TO bp11');
    const again = await reloaded.query(
      `SELECT quantity, cell_id, lot_number FROM order_picks WHERE id = $1`,
      [PICK],
    );
    await reloaded.end();
    expect(Number(again.rows[0].quantity)).toBe(3);
    expect(again.rows[0].cell_id).toBe(CELL);
    expect(again.rows[0].lot_number).toBe('LOT-1');

    const ship = {
      commandId: SHIP,
      tenantId: TENANT,
      orderId: ORDER,
      allowPartial: false,
      performedBy: USER,
    };
    await expect(applyShip(sqlOf(client), ship)).rejects.toThrow(
      /Incomplete order cannot be shipped/,
    );
    const held = await client.query(
      `SELECT quantity, reserved_quantity FROM inventory_items WHERE id = $1`,
      [STOCK],
    );
    expect(Number(held.rows[0].quantity)).toBe(10);
    expect(Number(held.rows[0].reserved_quantity)).toBe(5);

    const shipped = await applyShip(sqlOf(client), { ...ship, allowPartial: true });
    expect(shipped).toEqual({ deducted: 3, status: 'IN_PICKING' });
    const repeat = await applyShip(sqlOf(client), { ...ship, allowPartial: true });
    expect(repeat.deducted).toBe(0);
    const stock = await client.query(
      `SELECT quantity, reserved_quantity FROM inventory_items WHERE id = $1`,
      [STOCK],
    );
    const line = await client.query(`SELECT picked_quantity FROM order_items WHERE id = $1`, [
      LINE,
    ]);
    const journal = await client.query(
      `SELECT type, SUM(quantity)::int AS quantity FROM inventory_movements GROUP BY type`,
    );
    expect(Number(stock.rows[0].quantity)).toBe(7);
    expect(Number(stock.rows[0].reserved_quantity)).toBe(2);
    expect(Number(line.rows[0].picked_quantity)).toBe(3);
    expect(journal.rows).toEqual([{ type: 'OUTBOUND', quantity: 3 }]);
  });
});
