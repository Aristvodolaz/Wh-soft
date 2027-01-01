import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { RowChange, RowChangeListener } from './row-change-listener';

const DB = process.env.ORDERS_PG_DATABASE ?? '';
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('row change listener (PostgreSQL, migrated schema)', () => {
  const tenantId = randomUUID();
  const [first, second] = [randomUUID(), randomUUID()];
  let db: DataSource;
  let listener: RowChangeListener;
  let seen: RowChange[] = [];
  const settle = () => new Promise((r) => setTimeout(r, 900));
  const add = (run: Pick<DataSource, 'query'>, warehouseId: string) =>
    run.query(
      `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, quantity) VALUES ($1, $2, $3, 5)`,
      [tenantId, warehouseId, productId],
    );
  let productId: string;

  beforeAll(async () => {
    if (!DB.endsWith('_test')) throw new Error('Refusing: the database name must end with _test');
    db = await new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      database: DB,
    }).initialize();
    await db.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Listen', $2)`, [
      tenantId,
      `listen-${tenantId}`,
    ]);
    for (const id of [first, second]) {
      await db.query(
        `INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1, $2, 'W', $3)`,
        [id, tenantId, id.slice(0, 8)],
      );
    }
    [{ id: productId }] = await db.query(
      `INSERT INTO products (tenant_id, name, sku) VALUES ($1, 'P', 'P-1') RETURNING id`,
      [tenantId],
    );
    listener = new RowChangeListener(db);
    listener.onChange((change) => change.tenantId === tenantId && seen.push(change));
    await listener.listen();
  });

  beforeEach(() => {
    seen = [];
  });

  afterAll(async () => {
    await listener?.onModuleDestroy();
    for (const table of ['inventory_items', 'tasks', 'orders']) {
      await db?.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    }
    await db?.query(`DELETE FROM users WHERE tenant_id = $1`, [tenantId]);
    await db?.query(`DELETE FROM products WHERE tenant_id = $1`, [tenantId]);
    await db?.query(`DELETE FROM warehouses WHERE tenant_id = $1`, [tenantId]);
    await db?.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await db?.destroy();
  });

  it('reports each changed warehouse once for a transaction, and nothing for a rollback', async () => {
    await db
      .transaction(async (tx) => {
        await add(tx, first);
        throw new Error('undo');
      })
      .catch(() => undefined);
    await settle();
    expect(seen).toEqual([]);

    await db.transaction(async (tx) => {
      await add(tx, first);
      await tx.query(`UPDATE inventory_items SET quantity = quantity + 1 WHERE warehouse_id = $1`, [
        first,
      ]);
      await add(tx, second);
    });
    await settle();
    expect(seen.map((c) => c.warehouseId).sort()).toEqual([first, second].sort());
  });

  it('reports a deleted row', async () => {
    await db.query(`DELETE FROM inventory_items WHERE warehouse_id = $1`, [second]);
    await settle();
    expect(seen).toEqual([{ table: 'inventory_items', tenantId, warehouseId: second }]);
  });

  it('reports whose access has changed at commit, and stays silent on other writes', async () => {
    const [userId, sid] = [randomUUID(), randomUUID()];
    const changed: string[] = [];
    listener.onAccessChange((id) => id === userId && changed.push(id));
    await db.query(
      `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1, $2, 'l@example.invalid', 'L', 'L', 'WORKER')`,
      [userId, tenantId],
    );
    await db.query(
      `INSERT INTO user_sessions (id, tenant_id, user_id, refresh_hash, expires_at) VALUES ($1, $2, $3, 'h', now() + interval '1 hour')`,
      [sid, tenantId, userId],
    );
    const count = async (sql: string, params: unknown[]) => {
      changed.length = 0;
      await db.query(sql, params);
      await new Promise((r) => setTimeout(r, 200));
      return changed.length;
    };
    const user = (set: string) => count(`UPDATE users SET ${set} WHERE id = $1`, [userId]);
    const session = (set: string) => count(`UPDATE user_sessions SET ${set} WHERE id = $1`, [sid]);
    expect(await user(`last_login_at = now(), role = role`)).toBe(0);
    expect(await user(`read_warehouse_ids = ARRAY['${first}']::uuid[]`)).toBe(1);
    expect(await user(`role = 'MANAGER'`)).toBe(1);
    expect(await user(`is_active = false`)).toBe(1);
    expect(await session(`refresh_hash = 'h2', rotated_at = now()`)).toBe(0);
    expect(await session(`revoked_at = now()`)).toBe(1);
    expect(await session(`revoked_at = now()`)).toBe(0);
    // Signed out everywhere: one message for the user, not one per session.
    await db.query(
      `INSERT INTO user_sessions (id, tenant_id, user_id, refresh_hash, expires_at)
       SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), now() + interval '1 hour' FROM generate_series(1, 20)`,
      [tenantId, userId],
    );
    expect(
      await count(`UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1`, [userId]),
    ).toBe(1);
  });

  it('reports tasks and orders, also when no service event is published', async () => {
    await db.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title) VALUES ($1, $2, 'INSPECT', 'PENDING', 'T')`,
      [tenantId, first],
    );
    await db.query(
      `INSERT INTO orders (tenant_id, warehouse_id, order_number, type, status) VALUES ($1, $2, 'N-1', 'OUTBOUND', 'DRAFT')`,
      [tenantId, second],
    );
    await settle();
    expect(seen.map((c) => [c.table, c.warehouseId]).sort()).toEqual([
      ['orders', second],
      ['tasks', first],
    ]);
  });
});
