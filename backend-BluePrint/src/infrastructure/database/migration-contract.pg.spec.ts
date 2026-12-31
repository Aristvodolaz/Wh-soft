import { randomUUID } from 'crypto';
import { config } from 'dotenv';
import { resolve } from 'path';

// `pg` ships without type declarations in this project; typed locally to avoid a new dependency.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: Record<string, unknown>) => PgClient };
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/**
 * Contract tests against the database schema produced by the real migration chain.
 * Requires RUN_MIGRATION_PG=1, a migrated database whose name ends with _test (see .env.test).
 * Every negative case runs inside a transaction that is rolled back.
 */
const enabled = process.env.RUN_MIGRATION_PG === '1';
const describeIfPg = enabled ? describe : describe.skip;

describeIfPg('migration contract (PostgreSQL, migration-created schema)', () => {
  let client: PgClient;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let warehouseA: string;
  let orderA1: string;
  let orderA2: string;
  let itemA1: string;
  let productA: string;
  let inventoryItemA: string;
  let taskA: string;

  beforeAll(async () => {
    config({ path: resolve(process.cwd(), '.env.test'), override: true });
    if (!(process.env.DB_NAME ?? '').endsWith('_test')) {
      throw new Error('Refusing to run contract tests against a database not named *_test');
    }
    client = new Client({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });
    await client.connect();

    await client.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'T A',$2), ($3,'T B',$4)`, [
      tenantA,
      `ta-${tenantA}`,
      tenantB,
      `tb-${tenantB}`,
    ]);
    warehouseA = randomUUID();
    await client.query(
      `INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'WH A','WA')`,
      [warehouseA, tenantA],
    );
    productA = randomUUID();
    await client.query(
      `INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'SKU-A','Product A')`,
      [productA, tenantA],
    );
    inventoryItemA = randomUUID();
    await client.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id) VALUES ($1,$2,$3,$4)`,
      [inventoryItemA, tenantA, warehouseA, productA],
    );
    orderA1 = randomUUID();
    orderA2 = randomUUID();
    await client.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number) VALUES ($1,$3,$4,'A-1'), ($2,$3,$4,'A-2')`,
      [orderA1, orderA2, tenantA, warehouseA],
    );
    itemA1 = randomUUID();
    await client.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,$4,100)`,
      [itemA1, tenantA, orderA1, productA],
    );
    taskA = randomUUID();
    await client.query(
      `INSERT INTO tasks (id, tenant_id, warehouse_id, type, title) VALUES ($1,$2,$3,'PICK','Task A')`,
      [taskA, tenantA, warehouseA],
    );
  });

  afterAll(async () => {
    if (client) {
      await client
        .query(`DELETE FROM tasks WHERE tenant_id IN ($1,$2)`, [tenantA, tenantB])
        .catch(() => undefined);
      await client.end();
    }
  });

  async function expectRejected(sql: string, params: unknown[], constraint: RegExp): Promise<void> {
    await client.query('BEGIN');
    try {
      await expect(client.query(sql, params)).rejects.toThrow(constraint);
    } finally {
      await client.query('ROLLBACK');
    }
  }

  it('accepts a pick whose line belongs to the pick order (valid partial pick)', async () => {
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode)
         VALUES ($1,$2,$3,$4,$5,40,'SKU-A')`,
        [randomUUID(), tenantA, orderA1, itemA1, inventoryItemA],
      );
      const { rows } = await client.query(
        `SELECT count(*)::int n FROM order_picks WHERE order_id=$1`,
        [orderA1],
      );
      expect(rows[0].n).toBe(1);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('rejects a pick that names order A with a line of order B (same tenant)', async () => {
    await expectRejected(
      `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode)
       VALUES ($1,$2,$3,$4,$5,1,'SKU-A')`,
      [randomUUID(), tenantA, orderA2, itemA1, inventoryItemA],
      /fk_order_picks_line_of_order|violates foreign key/,
    );
  });

  it('rejects a pick that references another tenant order', async () => {
    await expectRejected(
      `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode)
       VALUES ($1,$2,$3,$4,$5,1,'SKU-A')`,
      [randomUUID(), tenantB, orderA1, itemA1, inventoryItemA],
      /violates foreign key/,
    );
  });

  it('rejects a non-positive pick quantity', async () => {
    await expectRejected(
      `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode)
       VALUES ($1,$2,$3,$4,$5,0,'SKU-A')`,
      [randomUUID(), tenantA, orderA1, itemA1, inventoryItemA],
      /chk_order_picks_quantity/,
    );
  });

  it('rejects a repeated pick command id (idempotency key is the primary key)', async () => {
    const commandId = randomUUID();
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode)
         VALUES ($1,$2,$3,$4,$5,5,'SKU-A')`,
        [commandId, tenantA, orderA1, itemA1, inventoryItemA],
      );
      await expect(
        client.query(
          `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode)
           VALUES ($1,$2,$3,$4,$5,5,'SKU-A')`,
          [commandId, tenantA, orderA1, itemA1, inventoryItemA],
        ),
      ).rejects.toThrow(/pk_order_picks|duplicate key/);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('rejects a task event that references a task of another tenant', async () => {
    await expectRejected(
      `INSERT INTO task_events (id, tenant_id, task_id, event_name) VALUES ($1,$2,$3,'task.completed')`,
      [randomUUID(), tenantB, taskA],
      /violates foreign key/,
    );
  });

  it('rejects a task effect that references a task of another tenant', async () => {
    await expectRejected(
      `INSERT INTO task_effects (id, tenant_id, task_id) VALUES ($1,$2,$3)`,
      [randomUUID(), tenantB, taskA],
      /violates foreign key/,
    );
  });

  it('rejects a slotting application for a warehouse of another tenant', async () => {
    await expectRejected(
      `INSERT INTO slotting_applications (tenant_id, warehouse_id, plan_id) VALUES ($1,$2,'plan-x')`,
      [tenantB, warehouseA],
      /violates foreign key/,
    );
  });
});
