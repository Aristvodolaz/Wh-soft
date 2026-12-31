import { applyStockMove, Sql } from './stock-move';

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
const WAREHOUSE = '00000000-0000-4000-8000-0000000000a2';
const PRODUCT = '00000000-0000-4000-8000-0000000000a3';
const CELL_A = '00000000-0000-4000-8000-0000000000b1';
const CELL_B = '00000000-0000-4000-8000-0000000000b2';
const CELL_C = '00000000-0000-4000-8000-0000000000b3';
const USER = '00000000-0000-4000-8000-0000000000c1';
const ITEM_A = '00000000-0000-4000-8000-0000000000d1';
const ITEM_B = '00000000-0000-4000-8000-0000000000d2';
const ITEM_LAST = '00000000-0000-4000-8000-0000000000d3';
const ITEM_LOT = '00000000-0000-4000-8000-0000000000d4';
const ITEM_LOT_2 = '00000000-0000-4000-8000-0000000000d5';
const ITEM_SERIAL = '00000000-0000-4000-8000-0000000000d6';
const ITEM_SERIAL_COPY = '00000000-0000-4000-8000-0000000000d7';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text, params) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres stock moves', () => {
  let admin: PgClient | null = null;

  beforeAll(async () => {
    if (!DB.database.endsWith('_test')) return;
    const client = new Client({ ...DB, connectionTimeoutMillis: 1000 });
    try {
      await client.connect();
    } catch {
      return;
    }
    admin = client;
    await admin.query('DROP SCHEMA IF EXISTS bp06 CASCADE');
    await admin.query('CREATE SCHEMA bp06');
    await admin.query('SET search_path TO bp06');
    await admin.query(
      `CREATE TYPE movement_type_enum AS ENUM ('INBOUND','OUTBOUND','TRANSFER','ADJUSTMENT','RETURN','DAMAGED')`,
    );
    await admin.query(
      `CREATE TYPE movement_status_enum AS ENUM ('PENDING','IN_PROGRESS','COMPLETED','CANCELLED')`,
    );
    await admin.query(
      `CREATE TABLE products (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, is_active boolean NOT NULL DEFAULT true, weight numeric, volume numeric, attributes jsonb)`,
    );
    await admin.query(
      `CREATE TABLE cells (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, is_active boolean NOT NULL DEFAULT true, is_occupied boolean NOT NULL DEFAULT false, max_weight numeric, max_volume numeric, code varchar, length_cm numeric, width_cm numeric, height_cm numeric)`,
    );
    await admin.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      cell_id uuid, quantity int NOT NULL, reserved_quantity int NOT NULL DEFAULT 0,
      lot_number varchar(100), serial_number varchar(100), expiry_date date, cost_price numeric,
      CONSTRAINT chk_inventory_serial_qty CHECK (serial_number IS NULL OR (quantity >= 0 AND quantity <= 1)))`);
    await admin.query(
      `CREATE UNIQUE INDEX uq_inventory_serial_per_tenant ON inventory_items (tenant_id, serial_number) WHERE serial_number IS NOT NULL`,
    );
    await admin.query(`CREATE UNIQUE INDEX uq_inventory_stock_identity ON inventory_items (
      tenant_id, warehouse_id, product_id,
      COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
      COALESCE(lot_number, ''), COALESCE(serial_number, ''), COALESCE(expiry_date, DATE '0001-01-01'))`);
    await admin.query(`CREATE TABLE inventory_movements (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, from_cell_id uuid, to_cell_id uuid,
      type movement_type_enum NOT NULL, status movement_status_enum NOT NULL,
      quantity int NOT NULL, reference varchar(255), notes text, performed_by uuid,
      completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      lot_number varchar(100), serial_number varchar(100), expiry_date date)`);
    await seed(admin);
  }, 15000);

  afterAll(async () => {
    if (!admin) return;
    await admin.query('DROP SCHEMA IF EXISTS bp06 CASCADE');
    await admin.end();
  });

  function needDb(): PgClient {
    if (!admin) {
      throw new Error('PostgreSQL test database is not available');
    }
    return admin;
  }

  it('two parallel transfers into one cell do not lose quantity', async () => {
    const db = needDb();
    const left = new Client(DB);
    const right = new Client(DB);
    await left.connect();
    await right.connect();
    await left.query('SET search_path TO bp06');
    await right.query('SET search_path TO bp06');
    try {
      await Promise.all([
        inTx(left, () => applyStockMove(sqlOf(left), transfer(ITEM_A, CELL_A, CELL_C, 3))),
        inTx(right, () => applyStockMove(sqlOf(right), transfer(ITEM_B, CELL_B, CELL_C, 3))),
      ]);
      const dest = await db.query(
        `SELECT COALESCE(SUM(quantity),0)::int AS n FROM inventory_items WHERE cell_id = $1`,
        [CELL_C],
      );
      expect(Number(dest.rows[0].n)).toBe(6);
    } finally {
      await left.end();
      await right.end();
    }
  });

  it('two issues of the last unit cannot go negative', async () => {
    const db = needDb();
    const first = new Client(DB);
    const second = new Client(DB);
    await first.connect();
    await second.connect();
    await first.query('SET search_path TO bp06');
    await second.query('SET search_path TO bp06');
    const results = await Promise.allSettled([issue(first), issue(second)]);
    await first.end();
    await second.end();
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const left = await db.query(`SELECT quantity FROM inventory_items WHERE id = $1`, [ITEM_LAST]);
    expect(Number(left.rows[0].quantity)).toBe(0);
  });

  it('does not merge different lots and rolls back a failed move', async () => {
    const db = needDb();
    await db.query('BEGIN');
    try {
      await applyStockMove(sqlOf(db), transfer(ITEM_LOT, CELL_A, CELL_B, 1));
      const lots = await db.query(
        `SELECT lot_number, quantity FROM inventory_items WHERE cell_id = $1 AND lot_number IS NOT NULL ORDER BY lot_number`,
        [CELL_B],
      );
      expect(lots.rows.map((row: Record<string, unknown>) => row.lot_number)).toEqual(['L1', 'L2']);
      await expect(
        applyStockMove(sqlOf(db), transfer(ITEM_LOT, CELL_A, CELL_B, 99)),
      ).rejects.toThrow(/Insufficient/);
      await db.query('ROLLBACK');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
    const after = await db.query(`SELECT quantity FROM inventory_items WHERE id = $1`, [ITEM_LOT]);
    expect(Number(after.rows[0].quantity)).toBe(2);
  });

  it('does not duplicate a serial number', async () => {
    const db = needDb();
    await expect(
      applyStockMove(sqlOf(db), transfer(ITEM_SERIAL, CELL_A, CELL_C, 2)),
    ).rejects.toThrow(/one unit/);
    await db.query('BEGIN');
    try {
      await applyStockMove(sqlOf(db), transfer(ITEM_SERIAL, CELL_A, CELL_C, 1));
      const moved = await db.query(
        `SELECT cell_id, quantity FROM inventory_items WHERE tenant_id = $1 AND serial_number = 'SN-1'`,
        [TENANT],
      );
      expect(moved.rows).toHaveLength(1);
      expect(moved.rows[0].cell_id).toBe(CELL_C);
      expect(Number(moved.rows[0].quantity)).toBe(1);
      await expect(
        db.query(
          `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, serial_number)
           VALUES ($1,$2,$3,$4,$5,1,'SN-1')`,
          [ITEM_SERIAL_COPY, TENANT, WAREHOUSE, PRODUCT, CELL_B],
        ),
      ).rejects.toThrow(/uq_inventory_serial_per_tenant/);
      await db.query('ROLLBACK');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
    const restored = await db.query(
      `SELECT cell_id, quantity FROM inventory_items WHERE tenant_id = $1 AND serial_number = 'SN-1'`,
      [TENANT],
    );
    expect(restored.rows).toHaveLength(1);
    expect(restored.rows[0].cell_id).toBe(CELL_A);
    expect(Number(restored.rows[0].quantity)).toBe(1);
  });
});

function transfer(itemId: string, from: string, to: string, quantity: number) {
  return {
    tenantId: TENANT,
    warehouseId: WAREHOUSE,
    inventoryItemId: itemId,
    type: 'TRANSFER',
    quantity,
    fromCellId: from,
    toCellId: to,
    performedBy: USER,
  };
}

async function seed(client: PgClient): Promise<void> {
  await client.query(`INSERT INTO products (id, tenant_id, is_active) VALUES ($1,$2,true)`, [
    PRODUCT,
    TENANT,
  ]);
  for (const id of [CELL_A, CELL_B, CELL_C]) {
    await client.query(
      `INSERT INTO cells (id, tenant_id, warehouse_id, is_active) VALUES ($1,$2,$3,true)`,
      [id, TENANT, WAREHOUSE],
    );
  }
  await client.query(
    `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number) VALUES
      ($1,$2,$3,$4,$5,3,NULL),
      ($6,$2,$3,$4,$7,3,NULL),
      ($8,$2,$3,$4,$5,1,'LAST'),
      ($9,$2,$3,$4,$5,2,'L1')`,
    [ITEM_A, TENANT, WAREHOUSE, PRODUCT, CELL_A, ITEM_B, CELL_B, ITEM_LAST, ITEM_LOT],
  );
  await client.query(
    `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number)
     VALUES ($1,$2,$3,$4,$5,1,'L2')`,
    [ITEM_LOT_2, TENANT, WAREHOUSE, PRODUCT, CELL_B],
  );
  await client.query(
    `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, serial_number)
     VALUES ($1,$2,$3,$4,$5,1,'SN-1')`,
    [ITEM_SERIAL, TENANT, WAREHOUSE, PRODUCT, CELL_A],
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

async function issue(client: PgClient): Promise<void> {
  await client.query('BEGIN');
  try {
    await applyStockMove(sqlOf(client), {
      tenantId: TENANT,
      warehouseId: WAREHOUSE,
      inventoryItemId: ITEM_LAST,
      type: 'OUTBOUND',
      quantity: 1,
      fromCellId: CELL_A,
      performedBy: USER,
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
