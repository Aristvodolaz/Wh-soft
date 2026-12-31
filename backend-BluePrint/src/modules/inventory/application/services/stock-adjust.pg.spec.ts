import { applyStockAdjustment } from './stock-adjust';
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
const CELL = '00000000-0000-4000-8000-0000000000c1';
const PRODUCT = '00000000-0000-4000-8000-0000000000e1';
const ITEM = '00000000-0000-4000-8000-0000000000d1';
const USER = '00000000-0000-4000-8000-0000000000f1';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text: string, params?: unknown[]) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres stock adjustments', () => {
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
    await db.query('DROP SCHEMA IF EXISTS bp07 CASCADE');
    await db.query('CREATE SCHEMA bp07');
    await db.query('SET search_path TO bp07');
    await db.query(
      `CREATE TYPE movement_type_enum AS ENUM ('INBOUND','OUTBOUND','TRANSFER','ADJUSTMENT','RETURN','DAMAGED')`,
    );
    await db.query(
      `CREATE TYPE movement_status_enum AS ENUM ('PENDING','IN_PROGRESS','COMPLETED','CANCELLED')`,
    );
    await db.query(
      `CREATE TABLE cells (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, is_occupied boolean NOT NULL DEFAULT false)`,
    );
    await db.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      cell_id uuid, quantity int NOT NULL, reserved_quantity int NOT NULL DEFAULT 0,
      lot_number varchar(100), serial_number varchar(100), expiry_date date)`);
    await db.query(`CREATE TABLE inventory_movements (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, from_cell_id uuid, to_cell_id uuid,
      type movement_type_enum NOT NULL, status movement_status_enum NOT NULL,
      quantity int NOT NULL, notes text, performed_by uuid, completed_at timestamptz,
      lot_number varchar(100), serial_number varchar(100), expiry_date date)`);
    await db.query(`INSERT INTO cells (id, tenant_id, warehouse_id) VALUES ($1, $2, $3)`, [
      CELL,
      TENANT,
      WAREHOUSE,
    ]);
    await db.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, cell_id, product_id, quantity, reserved_quantity)
       VALUES ($1, $2, $3, $4, $5, 10, 2)`,
      [ITEM, TENANT, WAREHOUSE, CELL, PRODUCT],
    );
  }, 15000);

  afterAll(async () => {
    if (!db) return;
    await db.query('DROP SCHEMA IF EXISTS bp07 CASCADE');
    await db.end();
  });

  function needDb(): PgClient {
    if (!db) throw new Error('PostgreSQL test database is not available');
    return db;
  }

  it('sets 10 to 8, rejects a stale repeat, then sets 10 to 12, and refuses a cut below reserved', async () => {
    const client = needDb();
    await client.query('BEGIN');
    try {
      const down = await applyStockAdjustment(sqlOf(client), {
        tenantId: TENANT,
        inventoryItemId: ITEM,
        warehouseId: WAREHOUSE,
        expectedQuantity: 10,
        actualQuantity: 8,
        reason: 'count',
        performedBy: USER,
      });
      expect(down).toEqual({ before: 10, after: 8 });

      const sameCount = await applyStockAdjustment(sqlOf(client), {
        tenantId: TENANT,
        inventoryItemId: ITEM,
        warehouseId: WAREHOUSE,
        expectedQuantity: 8,
        actualQuantity: 8,
        reason: 'count again',
        performedBy: USER,
      });
      expect(sameCount).toEqual({ before: 8, after: 8 });

      await expect(
        applyStockAdjustment(sqlOf(client), {
          tenantId: TENANT,
          inventoryItemId: ITEM,
          warehouseId: WAREHOUSE,
          expectedQuantity: 10,
          actualQuantity: 7,
          reason: 'other operator',
          performedBy: USER,
        }),
      ).rejects.toThrow(/changed/);

      const stayed = await client.query('SELECT quantity FROM inventory_items WHERE id = $1', [
        ITEM,
      ]);
      expect(Number(stayed.rows[0].quantity)).toBe(8);
      const firstJournal = await client.query('SELECT notes FROM inventory_movements');
      expect(firstJournal.rows).toHaveLength(1);
      expect(String(firstJournal.rows[0].notes)).toContain('before=10;after=8');

      await client.query('UPDATE inventory_items SET quantity = 10 WHERE id = $1', [ITEM]);
      await client.query('DELETE FROM inventory_movements');
      const up = await applyStockAdjustment(sqlOf(client), {
        tenantId: TENANT,
        inventoryItemId: ITEM,
        warehouseId: WAREHOUSE,
        expectedQuantity: 10,
        delta: 2,
        reason: 'found',
        performedBy: USER,
      });
      expect(up).toEqual({ before: 10, after: 12 });
      const raised = await client.query('SELECT quantity FROM inventory_items WHERE id = $1', [
        ITEM,
      ]);
      expect(Number(raised.rows[0].quantity)).toBe(12);

      await client.query(
        'UPDATE inventory_items SET quantity = 10, reserved_quantity = 6 WHERE id = $1',
        [ITEM],
      );
      await expect(
        applyStockAdjustment(sqlOf(client), {
          tenantId: TENANT,
          inventoryItemId: ITEM,
          warehouseId: WAREHOUSE,
          expectedQuantity: 10,
          actualQuantity: 5,
          reason: 'cut',
          performedBy: USER,
        }),
      ).rejects.toThrow(/reserved/);
      const kept = await client.query('SELECT quantity FROM inventory_items WHERE id = $1', [ITEM]);
      expect(Number(kept.rows[0].quantity)).toBe(10);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
