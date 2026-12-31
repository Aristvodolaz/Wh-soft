import { applyCancel, applyConfirm, applyCreateOrder, applyReserve } from './order-commands';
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
const PRODUCT_CANCEL = '00000000-0000-4000-8000-0000000000e2';
const STOCK = '00000000-0000-4000-8000-0000000000d1';
const STOCK_CANCEL = '00000000-0000-4000-8000-0000000000d2';
const ORDER_1 = '00000000-0000-4000-8000-0000000000f1';
const ORDER_2 = '00000000-0000-4000-8000-0000000000f2';
const ORDER_CANCEL = '00000000-0000-4000-8000-0000000000f3';
const ORDER_EMPTY = '00000000-0000-4000-8000-0000000000f4';
const ORDER_IN = '00000000-0000-4000-8000-0000000000f5';
const LINE_IN = '00000000-0000-4000-8000-0000000000c4';
const LINE_1 = '00000000-0000-4000-8000-0000000000c1';
const LINE_2 = '00000000-0000-4000-8000-0000000000c2';
const LINE_CANCEL = '00000000-0000-4000-8000-0000000000c3';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text, params) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres order reserve', () => {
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
    await db.query('DROP SCHEMA IF EXISTS bp09 CASCADE');
    await db.query('CREATE SCHEMA bp09');
    await db.query('SET search_path TO bp09');
    await db.query(`CREATE TABLE tenants (id uuid PRIMARY KEY, time_zone varchar NOT NULL)`);
    await db.query(`INSERT INTO tenants VALUES ($1, 'UTC')`, [TENANT]);
    await db.query(
      `CREATE TABLE products (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, sku text NOT NULL DEFAULT 'S-1', is_active boolean NOT NULL)`,
    );
    await db.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      quantity int NOT NULL, reserved_quantity int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(), expiry_date date)`);
    await db.query(`CREATE TABLE orders (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, order_number varchar NOT NULL,
      type varchar NOT NULL, status varchar NOT NULL, created_by uuid, metadata jsonb NOT NULL DEFAULT '{}',
      confirmed_at timestamptz, cancelled_at timestamptz)`);
    await db.query(`CREATE TABLE order_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, product_id uuid NOT NULL,
      status varchar NOT NULL, requested_quantity int NOT NULL, allocated_quantity int NOT NULL,
      picked_quantity int NOT NULL, notes text)`);
    await db.query(`CREATE TABLE order_reservations (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, order_id uuid NOT NULL, order_item_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, quantity int NOT NULL, released boolean NOT NULL)`);
    await db.query(`CREATE TABLE inbound_receipts (order_id uuid, tenant_id uuid, accepted int)`);
    await db.query(
      `CREATE TABLE order_picks (order_id uuid, tenant_id uuid, shipped_quantity int)`,
    );
    await db.query(
      `INSERT INTO products (id, tenant_id, is_active) VALUES ($1,$2,true), ($3,$2,true)`,
      [PRODUCT, TENANT, PRODUCT_CANCEL],
    );
    await db.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity) VALUES ($1,$2,$3,$4,10)`,
      [STOCK, TENANT, WAREHOUSE, PRODUCT],
    );
    await db.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity) VALUES ($1,$2,$3,$4,5)`,
      [STOCK_CANCEL, TENANT, WAREHOUSE, PRODUCT_CANCEL],
    );
    await seedOrder(db, ORDER_1, 'SO-1', LINE_1, 6);
    await seedOrder(db, ORDER_2, 'SO-2', LINE_2, 6);
    await seedOrder(db, ORDER_CANCEL, 'SO-3', LINE_CANCEL, 4, PRODUCT_CANCEL);
    await db.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,'SO-EMPTY','OUTBOUND','DRAFT')`,
      [ORDER_EMPTY, TENANT, WAREHOUSE],
    );
    await db.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,'PO-1','INBOUND','DRAFT')`,
      [ORDER_IN, TENANT, WAREHOUSE],
    );
    await db.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, status, requested_quantity, allocated_quantity, picked_quantity)
       VALUES ($1,$2,$3,$4,'PENDING',1,0,0)`,
      [LINE_IN, TENANT, ORDER_IN, PRODUCT],
    );
  }, 15000);

  afterAll(async () => {
    if (!db) return;
    await db.query('DROP SCHEMA IF EXISTS bp09 CASCADE');
    await db.end();
  });

  function needDb(): PgClient {
    if (!db) throw new Error('PostgreSQL test database is not available');
    return db;
  }

  it('rolls back the order when a later line is invalid', async () => {
    const client = needDb();
    await client.query('BEGIN');
    try {
      await expect(
        applyCreateOrder(sqlOf(client), {
          id: '00000000-0000-4000-8000-0000000000aa',
          tenantId: TENANT,
          warehouseId: WAREHOUSE,
          orderNumber: 'SO-BAD',
          type: 'OUTBOUND',
          createdBy: null,
          lines: [
            {
              id: '00000000-0000-4000-8000-0000000000ab',
              productId: PRODUCT,
              requestedQuantity: 1,
            },
            {
              id: '00000000-0000-4000-8000-0000000000ac',
              productId: '00000000-0000-4000-8000-0000000000ad',
              requestedQuantity: 1,
            },
          ],
        }),
      ).rejects.toThrow(/missing or inactive/);
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    const orders = await client.query(
      `SELECT count(*)::int AS n FROM orders WHERE order_number = 'SO-BAD'`,
    );
    expect(Number(orders.rows[0].n)).toBe(0);
  });

  it('does not let two orders reserve the same available quantity', async () => {
    const client = needDb();
    const left = new Client(DB);
    const right = new Client(DB);
    await left.connect();
    await right.connect();
    await left.query('SET search_path TO bp09');
    await right.query('SET search_path TO bp09');
    const results = await Promise.allSettled([
      inTx(left, () =>
        applyReserve(sqlOf(left), {
          tenantId: TENANT,
          orderId: ORDER_1,
          policy: 'FIFO',
          shortage: 'reject',
        }),
      ),
      inTx(right, () =>
        applyReserve(sqlOf(right), {
          tenantId: TENANT,
          orderId: ORDER_2,
          policy: 'FIFO',
          shortage: 'reject',
        }),
      ),
    ]);
    await left.end();
    await right.end();
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const stock = await client.query(
      `SELECT quantity, reserved_quantity FROM inventory_items WHERE id = $1`,
      [STOCK],
    );
    const quantity = Number(stock.rows[0].quantity);
    const reserved = Number(stock.rows[0].reserved_quantity);
    expect(reserved).toBe(6);
    expect(quantity - reserved).toBe(4);
  });

  it('releases a reserve once and refuses an empty confirm', async () => {
    const client = needDb();
    await applyReserve(sqlOf(client), {
      tenantId: TENANT,
      orderId: ORDER_CANCEL,
      policy: 'FEFO',
      shortage: 'reject',
    });
    await applyCancel(sqlOf(client), { tenantId: TENANT, orderId: ORDER_CANCEL });
    const once = await client.query(
      `SELECT quantity, reserved_quantity FROM inventory_items WHERE id = $1`,
      [STOCK_CANCEL],
    );
    expect(Number(once.rows[0].quantity) - Number(once.rows[0].reserved_quantity)).toBe(5);
    expect(Number(once.rows[0].reserved_quantity)).toBe(0);
    await expect(
      applyCancel(sqlOf(client), { tenantId: TENANT, orderId: ORDER_CANCEL }),
    ).rejects.toThrow(/already released/);
    const twice = await client.query(
      `SELECT reserved_quantity FROM inventory_items WHERE id = $1`,
      [STOCK_CANCEL],
    );
    expect(Number(twice.rows[0].reserved_quantity)).toBe(0);
    await expect(
      applyConfirm(sqlOf(client), { tenantId: TENANT, orderId: ORDER_EMPTY, policy: 'FEFO' }),
    ).rejects.toThrow(/Empty order/);
    const empty = await client.query(`SELECT status FROM orders WHERE id = $1`, [ORDER_EMPTY]);
    expect(empty.rows[0].status).toBe('DRAFT');
  });

  it('lets only one confirm win when two commands race', async () => {
    const left = new Client(DB);
    const right = new Client(DB);
    await left.connect();
    await right.connect();
    await left.query('SET search_path TO bp09');
    await right.query('SET search_path TO bp09');
    const results = await Promise.allSettled([
      inTx(left, () =>
        applyConfirm(sqlOf(left), { tenantId: TENANT, orderId: ORDER_IN, policy: 'FEFO' }),
      ),
      inTx(right, () =>
        applyConfirm(sqlOf(right), { tenantId: TENANT, orderId: ORDER_IN, policy: 'FEFO' }),
      ),
    ]);
    await left.end();
    await right.end();
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(1);
    const status = await needDb().query(`SELECT status FROM orders WHERE id = $1`, [ORDER_IN]);
    expect(status.rows[0].status).toBe('CONFIRMED');
  });
});

async function seedOrder(
  client: PgClient,
  orderId: string,
  number: string,
  lineId: string,
  quantity: number,
  productId = PRODUCT,
): Promise<void> {
  await client.query(
    `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,$4,'OUTBOUND','DRAFT')`,
    [orderId, TENANT, WAREHOUSE, number],
  );
  await client.query(
    `INSERT INTO order_items (id, tenant_id, order_id, product_id, status, requested_quantity, allocated_quantity, picked_quantity)
     VALUES ($1,$2,$3,$4,'PENDING',$5,0,0)`,
    [lineId, TENANT, orderId, productId, quantity],
  );
}

async function inTx(client: PgClient, work: () => Promise<unknown>): Promise<void> {
  await client.query('BEGIN');
  try {
    await work();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
