import { randomUUID } from 'crypto';
import { applyPlannedRelease, planReconciliation } from './reservation-reconciliation';
import { Sql } from '../../../inventory/application/services/stock-move';

/**
 * AT-RES-08: reconciliation running concurrently with other writers, on the migrated schema.
 * Two real connections; locks are held deliberately to force the interleaving. Synthetic data only.
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* pointing at a database whose name ends in _test.
 */

interface PgClient {
  connect(): Promise<void>;
  query(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: Array<Record<string, any>>; rowCount: number }>;
  end(): Promise<void>;
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: object) => PgClient };
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

function config(): object {
  for (const key of ['ORDERS_PG_HOST', 'ORDERS_PG_PORT', 'ORDERS_PG_USER', 'ORDERS_PG_PASSWORD']) {
    if (!process.env[key]) throw new Error(`${key} is required when RUN_STOCK_PG=1`);
  }
  const database = process.env.ORDERS_PG_DATABASE ?? '';
  if (!database.endsWith('_test')) throw new Error('ORDERS_PG_DATABASE must end with _test.');
  return {
    host: process.env.ORDERS_PG_HOST,
    port: Number(process.env.ORDERS_PG_PORT),
    database,
    user: process.env.ORDERS_PG_USER,
    password: process.env.ORDERS_PG_PASSWORD,
    connectionTimeoutMillis: 2000,
  };
}
const sqlOf = (c: PgClient): Sql => ({ query: async (t, p = []) => (await c.query(t, p)).rows });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describePg('AT-RES-08: reconciliation under concurrency (migrated schema)', () => {
  const clients: PgClient[] = [];
  const tenants: string[] = [];
  let admin: PgClient;

  beforeAll(async () => {
    admin = new Client(config());
    await admin.connect();
  });
  afterAll(async () => {
    for (const t of tenants) {
      for (const table of [
        'order_reservations',
        'order_shipments',
        'order_picks',
        'order_items',
        'orders',
        'inventory_items',
        'products',
        'warehouses',
        'users',
      ]) {
        await admin.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t]);
      }
      await admin.query('DELETE FROM tenants WHERE id = $1', [t]);
    }
    for (const c of clients) await c.end();
    await admin.end();
  });

  async function connection(): Promise<PgClient> {
    const c = new Client(config());
    await c.connect();
    clients.push(c);
    return c;
  }

  async function fixture() {
    const t = { id: randomUUID(), wh: randomUUID(), product: randomUUID(), user: randomUUID() };
    await admin.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'AT-RES-08',$2)`, [
      t.id,
      `at08-${t.id}`,
    ]);
    tenants.push(t.id);
    await admin.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email) VALUES ($1,$2,'C','T',$3)`,
      [t.user, t.id, `at08-${t.user}@example.invalid`],
    );
    await admin.query(
      `INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'WH','WH')`,
      [t.wh, t.id],
    );
    await admin.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,$3,'P')`, [
      t.product,
      t.id,
      `SKU-${t.id.slice(0, 8)}`,
    ]);
    return t;
  }
  async function lot(
    t: { id: string; wh: string; product: string },
    quantity: number,
    reserved: number,
  ) {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity, reserved_quantity, lot_number) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, t.id, t.wh, t.product, quantity, reserved, `LOT-${id}`],
    );
    return id;
  }
  async function cancelledOrder(
    t: { id: string; wh: string; product: string },
    lotId: string,
    qty: number,
  ) {
    const orderId = randomUUID();
    const itemId = randomUUID();
    const resId = randomUUID();
    await admin.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status, metadata) VALUES ($1,$2,$3,$4,'OUTBOUND','CANCELLED','{}')`,
      [orderId, t.id, t.wh, `ORD-${orderId.slice(0, 8)}`],
    );
    await admin.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, status, requested_quantity, allocated_quantity, picked_quantity) VALUES ($1,$2,$3,$4,'CANCELLED',$5,0,0)`,
      [itemId, t.id, orderId, t.product, qty],
    );
    await admin.query(
      `INSERT INTO order_reservations (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, released) VALUES ($1,$2,$3,$4,$5,$6,false)`,
      [resId, t.id, orderId, itemId, lotId, qty],
    );
    return { orderId, itemId, resId };
  }
  async function reservedOf(lotId: string) {
    return Number(
      (await admin.query('SELECT reserved_quantity FROM inventory_items WHERE id = $1', [lotId]))
        .rows[0].reserved_quantity,
    );
  }

  it('a pick that locks the order first makes the release wait; the release then sees the pick and skips', async () => {
    const t = await fixture();
    const lotId = await lot(t, 100, 60);
    const o = await cancelledOrder(t, lotId, 60);
    const plan = await planReconciliation(sqlOf(admin), t.id);
    expect(plan.items.map((i) => i.reservationId)).toEqual([o.resId]);

    // Writer: takes the order lock first (as the fulfilment path does), then records a pick.
    const writer = await connection();
    await writer.query('BEGIN');
    await writer.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [o.orderId]);
    await writer.query(
      `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode, shipped_quantity)
       VALUES ($1,$2,$3,$4,$5,5,$6,0)`,
      [randomUUID(), t.id, o.orderId, o.itemId, lotId, `BC-${randomUUID()}`],
    );

    // Reconciliation runs its apply transaction while the writer still holds the order lock.
    const reconcile = await connection();
    let finished = false;
    const applied = (async () => {
      await reconcile.query('BEGIN');
      try {
        const r = await applyPlannedRelease(sqlOf(reconcile), t.id, plan.items[0]);
        await reconcile.query('COMMIT');
        return r;
      } catch (e) {
        await reconcile.query('ROLLBACK');
        throw e;
      }
    })().finally(() => (finished = true));

    await sleep(400);
    expect(finished).toBe(false); // blocked behind the order lock, not racing past it
    await writer.query('COMMIT');
    const result = await applied;

    expect(result.outcome).toBe('SKIPPED_CHANGED');
    expect(await reservedOf(lotId)).toBe(60); // unchanged: the pick's order is not released
    const res = await admin.query(
      'SELECT quantity, released FROM order_reservations WHERE id = $1',
      [o.resId],
    );
    expect(res.rows[0]).toEqual({ quantity: 60, released: false });
  });

  it('a plan made stale by a concurrent reservation change is not applied over the newer state', async () => {
    const t = await fixture();
    const lotId = await lot(t, 100, 60);
    const o = await cancelledOrder(t, lotId, 60);
    const plan = await planReconciliation(sqlOf(admin), t.id);

    const writer = await connection();
    await writer.query('BEGIN');
    await writer.query('SELECT id FROM order_reservations WHERE id = $1 FOR UPDATE', [o.resId]);
    await writer.query('UPDATE order_reservations SET quantity = 30 WHERE id = $1', [o.resId]);

    const reconcile = await connection();
    let finished = false;
    const applied = (async () => {
      await reconcile.query('BEGIN');
      try {
        const r = await applyPlannedRelease(sqlOf(reconcile), t.id, plan.items[0]);
        await reconcile.query('COMMIT');
        return r;
      } catch (e) {
        await reconcile.query('ROLLBACK');
        throw e;
      }
    })().finally(() => (finished = true));

    await sleep(400);
    expect(finished).toBe(false);
    await writer.query('COMMIT');
    expect((await applied).outcome).toBe('SKIPPED_CHANGED');
    const res = await admin.query(
      'SELECT quantity, released FROM order_reservations WHERE id = $1',
      [o.resId],
    );
    expect(res.rows[0]).toEqual({ quantity: 30, released: false });
    expect(await reservedOf(lotId)).toBe(60);
  });

  it('two releases on the same lot run concurrently without deadlock and both apply once', async () => {
    const t = await fixture();
    const lotId = await lot(t, 100, 100);
    const a = await cancelledOrder(t, lotId, 60);
    const b = await cancelledOrder(t, lotId, 40);
    const plan = await planReconciliation(sqlOf(admin), t.id);
    expect(plan.items.length).toBe(2);

    const runOne = async (item: (typeof plan.items)[number]) => {
      const c = await connection();
      await c.query('BEGIN');
      try {
        const r = await applyPlannedRelease(sqlOf(c), t.id, item);
        await c.query('COMMIT');
        return r;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    };
    const results = await Promise.all(plan.items.map(runOne));
    expect(results.map((r) => r.outcome).sort()).toEqual(['RELEASED', 'RELEASED']);
    expect(await reservedOf(lotId)).toBe(0);
    const rows = await admin.query(
      'SELECT id, released FROM order_reservations WHERE id = ANY($1::uuid[])',
      [[a.resId, b.resId]],
    );
    expect(rows.rows.every((r) => r.released === true)).toBe(true);
  });
});
