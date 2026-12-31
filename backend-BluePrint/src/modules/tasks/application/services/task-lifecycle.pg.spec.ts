import { cancelTask, claimTask, completeTask } from './task-lifecycle';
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
const CELL_A = '00000000-0000-4000-8000-0000000000c1';
const CELL_B = '00000000-0000-4000-8000-0000000000c2';
const STOCK = '00000000-0000-4000-8000-0000000000d1';
const TASK_CLAIM = '00000000-0000-4000-8000-0000000000f1';
const TASK_MOVE = '00000000-0000-4000-8000-0000000000f2';
const COMMAND = '00000000-0000-4000-8000-000000000091';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text, params) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres task claim and complete', () => {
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
    await db.query('DROP SCHEMA IF EXISTS bp12 CASCADE');
    await db.query('CREATE SCHEMA bp12');
    await db.query('SET search_path TO bp12');
    await db.query(
      `CREATE TYPE movement_type_enum AS ENUM ('INBOUND','OUTBOUND','TRANSFER','ADJUSTMENT','RETURN','DAMAGED')`,
    );
    await db.query(
      `CREATE TYPE movement_status_enum AS ENUM ('PENDING','IN_PROGRESS','COMPLETED','CANCELLED')`,
    );
    await db.query(`CREATE TABLE products (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, is_active boolean NOT NULL DEFAULT true, weight numeric, volume numeric, attributes jsonb)`);
    await db.query(
      `CREATE TABLE zones (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, type varchar NOT NULL)`,
    );
    await db.query(`CREATE TABLE cells (
      code varchar, zone_id uuid,
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
      is_active boolean NOT NULL DEFAULT true, is_occupied boolean NOT NULL DEFAULT false,
      max_weight numeric, max_volume numeric,
      length_cm numeric, width_cm numeric, height_cm numeric)`);
    await db.query(`CREATE TABLE inventory_items (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      cell_id uuid, quantity int NOT NULL, reserved_quantity int NOT NULL DEFAULT 0,
      lot_number varchar(100), serial_number varchar(100), expiry_date date, cost_price numeric)`);
    await db.query(`CREATE UNIQUE INDEX uq_inventory_stock_identity ON inventory_items (
      tenant_id, warehouse_id, product_id,
      COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
      COALESCE(lot_number, ''), COALESCE(serial_number, ''), COALESCE(expiry_date, DATE '0001-01-01'))`);
    await db.query(`CREATE TABLE inventory_movements (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL, from_cell_id uuid, to_cell_id uuid,
      type movement_type_enum NOT NULL, status movement_status_enum NOT NULL,
      quantity int NOT NULL, reference varchar(255), notes text, performed_by uuid,
      completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      lot_number varchar(100), serial_number varchar(100), expiry_date date)`);
    await db.query(`CREATE TABLE tasks (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, type varchar NOT NULL,
      status varchar NOT NULL, assigned_to uuid, assigned_at timestamptz, completed_at timestamptz,
      order_id uuid, from_cell_id uuid, to_cell_id uuid, product_id uuid, quantity int, metadata jsonb)`);
    await db.query(`CREATE TABLE task_events (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, task_id uuid NOT NULL, event_name varchar NOT NULL)`);
    await db.query(`CREATE TABLE task_effects (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, task_id uuid NOT NULL)`);
    await db.query(`INSERT INTO products (id, tenant_id) VALUES ($1,$2)`, [PRODUCT, TENANT]);
    await db.query(
      `INSERT INTO cells (id, tenant_id, warehouse_id) VALUES ($1,$2,$3), ($4,$2,$3)`,
      [CELL_A, TENANT, WAREHOUSE, CELL_B],
    );
    await db.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity)
       VALUES ($1,$2,$3,$4,$5,4)`,
      [STOCK, TENANT, WAREHOUSE, PRODUCT, CELL_A],
    );
    await db.query(
      `INSERT INTO tasks (id, tenant_id, warehouse_id, type, status, metadata)
       VALUES ($1,$2,$3,'COUNT','PENDING','{}')`,
      [TASK_CLAIM, TENANT, WAREHOUSE],
    );
    await db.query(
      `INSERT INTO tasks (
         id, tenant_id, warehouse_id, type, status, from_cell_id, to_cell_id, product_id, quantity, metadata
       ) VALUES ($1,$2,$3,'TRANSFER','IN_PROGRESS',$4,$5,$6,1,$7::jsonb)`,
      [
        TASK_MOVE,
        TENANT,
        WAREHOUSE,
        CELL_A,
        CELL_B,
        PRODUCT,
        JSON.stringify({ inventoryItemId: STOCK }),
      ],
    );
  }, 15000);

  afterAll(async () => {
    if (!db) return;
    await db.query('DROP SCHEMA IF EXISTS bp12 CASCADE');
    await db.end();
  });

  function needDb(): PgClient {
    if (!db) throw new Error('PostgreSQL test database is not available');
    return db;
  }

  it('gives one assignee when 20 workers claim the same task', async () => {
    const client = needDb();
    const attempts = await Promise.allSettled(
      Array.from({ length: 20 }, (_, index) => claimOnce(index)),
    );
    expect(attempts.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const rows = await client.query(`SELECT status, assigned_to FROM tasks WHERE id = $1`, [
      TASK_CLAIM,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].status).toBe('ASSIGNED');
    expect(rows.rows[0].assigned_to).toBeTruthy();
  });

  it('does not post a second movement and rolls back a failed complete', async () => {
    const client = needDb();
    await client.query('BEGIN');
    try {
      await client.query(`UPDATE tasks SET quantity = 100 WHERE id = $1`, [TASK_MOVE]);
      await expect(
        completeTask(sqlOf(client), {
          commandId: '00000000-0000-4000-8000-000000000099',
          tenantId: TENANT,
          taskId: TASK_MOVE,
          performedBy: TENANT,
        }),
      ).rejects.toThrow(/Insufficient/);
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    const held = await client.query(`SELECT status, quantity FROM tasks WHERE id = $1`, [
      TASK_MOVE,
    ]);
    const stock = await client.query(`SELECT quantity FROM inventory_items WHERE id = $1`, [STOCK]);
    expect(held.rows[0].status).toBe('IN_PROGRESS');
    expect(Number(held.rows[0].quantity)).toBe(1);
    expect(Number(stock.rows[0].quantity)).toBe(4);

    await completeTask(sqlOf(client), {
      commandId: COMMAND,
      tenantId: TENANT,
      taskId: TASK_MOVE,
      performedBy: TENANT,
    });
    await completeTask(sqlOf(client), {
      commandId: COMMAND,
      tenantId: TENANT,
      taskId: TASK_MOVE,
      performedBy: TENANT,
    });
    const movements = await client.query(`SELECT count(*)::int AS n FROM inventory_movements`);
    const after = await client.query(`SELECT quantity FROM inventory_items WHERE id = $1`, [STOCK]);
    const events = await client.query(
      `SELECT count(*)::int AS n FROM task_events WHERE task_id = $1`,
      [TASK_MOVE],
    );
    expect(Number(movements.rows[0].n)).toBe(1);
    expect(Number(after.rows[0].quantity)).toBe(3);
    expect(Number(events.rows[0].n)).toBe(1);
    await expect(
      cancelTask(sqlOf(client), { tenantId: TENANT, taskId: TASK_MOVE }),
    ).rejects.toThrow(/compensating command/);
    const status = await client.query(`SELECT status FROM tasks WHERE id = $1`, [TASK_MOVE]);
    expect(status.rows[0].status).toBe('COMPLETED');
  });
});

async function claimOnce(index: number): Promise<void> {
  const client = new Client(DB);
  await client.connect();
  await client.query('SET search_path TO bp12');
  const user = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
  try {
    await client.query('BEGIN');
    await claimTask(sqlOf(client), { tenantId: TENANT, taskId: TASK_CLAIM, userId: user });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
