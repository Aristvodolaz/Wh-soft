import { randomUUID } from 'crypto';
import { applyPlannedRelease, planReconciliation } from './reservation-reconciliation';
import { Sql } from '../../../inventory/application/services/stock-move';

/**
 * Reservation reconciliation against the MIGRATED schema. Synthetic data only.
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

function sqlOf(client: PgClient): Sql {
  return { query: async (text, params = []) => (await client.query(text, params)).rows };
}

describePg('reservation reconciliation (migrated schema)', () => {
  let db: PgClient;
  const tenants: string[] = [];

  beforeAll(async () => {
    db = new Client(config());
    await db.connect();
  });
  afterAll(async () => {
    for (const t of tenants) {
      await db.query('DELETE FROM order_reservations WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM order_shipments WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM order_picks WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM order_items WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM orders WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM inventory_items WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM products WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM warehouses WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM users WHERE tenant_id = $1', [t]);
      await db.query('DELETE FROM tenants WHERE id = $1', [t]);
    }
    await db.end();
  });

  async function tenant() {
    const t = { id: randomUUID(), wh: randomUUID(), product: randomUUID(), user: randomUUID() };
    await db.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Recon test', $2)`, [
      t.id,
      `recon-${t.id}`,
    ]);
    tenants.push(t.id);
    await db.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email) VALUES ($1,$2,'R','T',$3)`,
      [t.user, t.id, `recon-${t.user}@example.invalid`],
    );
    await db.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'WH','WH')`, [
      t.wh,
      t.id,
    ]);
    await db.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,$3,'Product')`, [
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
    await db.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity, reserved_quantity, lot_number)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, t.id, t.wh, t.product, quantity, reserved, `LOT-${id}`],
    );
    return id;
  }

  /** One order line. `shippedQty` > 0 adds a pick line that is shipped, and a shipment record when `shipment` is true. */
  async function order(
    t: { id: string; wh: string; product: string },
    status: string,
    requested: number,
    opts: { shippedQty?: number; shipment?: boolean; lotId: string },
  ) {
    const orderId = randomUUID();
    const itemId = randomUUID();
    await db.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status, metadata) VALUES ($1,$2,$3,$4,'OUTBOUND',$5,'{}')`,
      [orderId, t.id, t.wh, `ORD-${orderId.slice(0, 8)}`, status],
    );
    await db.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, status, requested_quantity, allocated_quantity, picked_quantity)
       VALUES ($1,$2,$3,$4,'PICKED',$5,0,0)`,
      [itemId, t.id, orderId, t.product, requested],
    );
    if (opts.shippedQty) {
      await db.query(
        `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, barcode, shipped_quantity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$6)`,
        [randomUUID(), t.id, orderId, itemId, opts.lotId, opts.shippedQty, `BC-${randomUUID()}`],
      );
    }
    if (opts.shipment) {
      await db.query(
        `INSERT INTO order_shipments (id, tenant_id, order_id, deducted, partial) VALUES ($1,$2,$3,$4,false)`,
        [randomUUID(), t.id, orderId, opts.shippedQty ?? 0],
      );
    }
    return { orderId, itemId };
  }

  async function reservation(
    t: { id: string },
    orderId: string,
    itemId: string,
    lotId: string,
    quantity: number,
  ) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO order_reservations (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, released)
       VALUES ($1,$2,$3,$4,$5,$6,false)`,
      [id, t.id, orderId, itemId, lotId, quantity],
    );
    return id;
  }

  async function state(reservationId: string) {
    const r = await db.query('SELECT quantity, released FROM order_reservations WHERE id = $1', [
      reservationId,
    ]);
    return r.rows[0] as { quantity: number; released: boolean };
  }
  async function lotState(lotId: string) {
    const r = await db.query(
      'SELECT quantity, reserved_quantity FROM inventory_items WHERE id = $1',
      [lotId],
    );
    return { quantity: Number(r.rows[0].quantity), reserved: Number(r.rows[0].reserved_quantity) };
  }

  it('AT-RES-01: releases only the residual of a fully shipped order and never reduces physical stock again', async () => {
    const t = await tenant();
    // Physical 60 left after shipping 100 from 160; the legacy residual reservation of 60 remains.
    const lotId = await lot(t, 60, 60);
    const o = await order(t, 'SHIPPED', 100, { shippedQty: 100, shipment: true, lotId });
    const res = await reservation(t, o.orderId, o.itemId, lotId, 60);

    const plan = await planReconciliation(sqlOf(db), t.id);
    expect(plan.counts.SAFE_TO_RECONCILE).toBe(1);
    expect(plan.items[0].expectedReleaseQty).toBe(60);
    expect(plan.items[0].lotAvailableAfter - plan.items[0].lotAvailableBefore).toBe(60);

    await db.query('BEGIN');
    const result = await applyPlannedRelease(sqlOf(db), t.id, plan.items[0]);
    await db.query('COMMIT');
    expect(result.outcome).toBe('RELEASED');
    expect(await state(res)).toEqual({ quantity: 0, released: true });
    expect(await lotState(lotId)).toEqual({ quantity: 60, reserved: 0 });
  });

  it('AT-RES-09: dry run changes nothing', async () => {
    const t = await tenant();
    const lotId = await lot(t, 60, 60);
    const o = await order(t, 'SHIPPED', 100, { shippedQty: 100, shipment: true, lotId });
    const res = await reservation(t, o.orderId, o.itemId, lotId, 60);
    const before = { r: await state(res), l: await lotState(lotId) };
    const plan = await planReconciliation(sqlOf(db), t.id);
    expect(plan.items.length).toBe(1);
    expect({ r: await state(res), l: await lotState(lotId) }).toEqual(before);
  });

  it('AT-RES-07: repeating an approved release does not duplicate the effect', async () => {
    const t = await tenant();
    const lotId = await lot(t, 60, 60);
    const o = await order(t, 'SHIPPED', 100, { shippedQty: 100, shipment: true, lotId });
    const res = await reservation(t, o.orderId, o.itemId, lotId, 60);
    const plan = await planReconciliation(sqlOf(db), t.id);
    await db.query('BEGIN');
    await applyPlannedRelease(sqlOf(db), t.id, plan.items[0]);
    await db.query('COMMIT');
    await db.query('BEGIN');
    const again = await applyPlannedRelease(sqlOf(db), t.id, plan.items[0]);
    await db.query('COMMIT');
    expect(again.outcome).toBe('SKIPPED_CHANGED');
    expect(await state(res)).toEqual({ quantity: 0, released: true });
    expect(await lotState(lotId)).toEqual({ quantity: 60, reserved: 0 });
  });

  it('a stale plan is not applied when the reservation changed after the dry run', async () => {
    const t = await tenant();
    const lotId = await lot(t, 60, 60);
    const o = await order(t, 'CANCELLED', 60, { lotId });
    const res = await reservation(t, o.orderId, o.itemId, lotId, 60);
    const plan = await planReconciliation(sqlOf(db), t.id);
    expect(plan.items.length).toBe(1);
    await db.query('UPDATE order_reservations SET quantity = 30 WHERE id = $1', [res]);
    await db.query('BEGIN');
    const result = await applyPlannedRelease(sqlOf(db), t.id, plan.items[0]);
    await db.query('COMMIT');
    expect(result.outcome).toBe('SKIPPED_CHANGED');
    expect(await state(res)).toEqual({ quantity: 30, released: false });
    expect(await lotState(lotId)).toEqual({ quantity: 60, reserved: 60 });
  });

  it('AT-RES-04: SHIPPED status without shipment records is reported and never released', async () => {
    const t = await tenant();
    const lotId = await lot(t, 60, 60);
    const o = await order(t, 'SHIPPED', 100, { shippedQty: 40, shipment: false, lotId });
    await reservation(t, o.orderId, o.itemId, lotId, 60);
    const plan = await planReconciliation(sqlOf(db), t.id);
    expect(plan.counts.MANUAL_REVIEW_REQUIRED).toBe(1);
    expect(plan.items.length).toBe(0);
  });

  it('AT-RES-05: a release for a cancelled order never touches another order on the same lot', async () => {
    const t = await tenant();
    const lotId = await lot(t, 100, 100);
    const cancelled = await order(t, 'CANCELLED', 60, { lotId });
    const cancelledRes = await reservation(t, cancelled.orderId, cancelled.itemId, lotId, 60);
    const active = await order(t, 'PACKED', 40, { lotId });
    const activeRes = await reservation(t, active.orderId, active.itemId, lotId, 40);
    const plan = await planReconciliation(sqlOf(db), t.id);
    expect(plan.items.map((i) => i.reservationId)).toEqual([cancelledRes]);
    await db.query('BEGIN');
    await applyPlannedRelease(sqlOf(db), t.id, plan.items[0]);
    await db.query('COMMIT');
    expect(await state(activeRes)).toEqual({ quantity: 40, released: false });
    expect(await lotState(lotId)).toEqual({ quantity: 100, reserved: 40 });
  });

  it("AT-RES-06: a plan for one tenant never lists another tenant's reservations", async () => {
    const a = await tenant();
    const b = await tenant();
    const lotB = await lot(b, 60, 60);
    const oB = await order(b, 'CANCELLED', 60, { lotId: lotB });
    const resB = await reservation(b, oB.orderId, oB.itemId, lotB, 60);
    const planA = await planReconciliation(sqlOf(db), a.id, [resB]);
    expect(planA.examined).toBe(0);
    expect(planA.items).toEqual([]);
    expect(await state(resB)).toEqual({ quantity: 60, released: false });
  });
});
