import { randomUUID } from 'crypto';
import { applyPick, applyShip } from './fulfill-stock';
import { applyReserve } from './order-commands';
import { Sql } from '../../../inventory/application/services/stock-move';

/**
 * PostgreSQL integration tests against the MIGRATED schema (migrations 001 to 025 applied by the
 * migration runner). No tables are created here. The database must already be migrated.
 *
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_DATABASE ending in _test. Every connection setting is required.
 * Each test uses its own tenant; all rows are removed in afterAll.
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

const enabled = process.env.RUN_STOCK_PG === '1';
const describePg = enabled ? describe : describe.skip;

function config(): object {
  const required = [
    'ORDERS_PG_HOST',
    'ORDERS_PG_PORT',
    'ORDERS_PG_DATABASE',
    'ORDERS_PG_USER',
    'ORDERS_PG_PASSWORD',
  ];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length > 0)
    throw new Error(`Set ${missing.join(', ')} to run the migrated-schema PG tests.`);
  const database = process.env.ORDERS_PG_DATABASE as string;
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

async function inTx<T>(client: PgClient, work: (sql: Sql) => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await work(sqlOf(client));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

interface Tenant {
  tenantId: string;
  warehouseId: string;
  productId: string;
  sku: string;
  userId: string;
}

describePg('migrated schema: fulfilment (PostgreSQL integration)', () => {
  let admin: PgClient;
  const tenants: string[] = [];
  const clients: PgClient[] = [];

  async function connection(): Promise<PgClient> {
    const client = new Client(config());
    await client.connect();
    clients.push(client);
    return client;
  }

  async function newTenant(): Promise<Tenant> {
    const tenantId = randomUUID();
    const warehouseId = randomUUID();
    const productId = randomUUID();
    const sku = `SKU-${randomUUID().slice(0, 8)}`;
    const userId = randomUUID();
    await admin.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'PG test', $2)`, [
      tenantId,
      `pg-${tenantId}`,
    ]);
    tenants.push(tenantId);
    await admin.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email) VALUES ($1,$2,'PG','Test',$3)`,
      [userId, tenantId, `pg-${userId}@example.invalid`],
    );
    await admin.query(
      `INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'WH','WH')`,
      [warehouseId, tenantId],
    );
    await admin.query(
      `INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,$3,'Product')`,
      [productId, tenantId, sku],
    );
    return { tenantId, warehouseId, productId, sku, userId };
  }

  async function newLot(t: Tenant, quantity: number): Promise<string> {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity, reserved_quantity, lot_number)
       VALUES ($1,$2,$3,$4,$5,0,$6)`,
      [id, t.tenantId, t.warehouseId, t.productId, quantity, `LOT-${randomUUID()}`],
    );
    return id;
  }

  /** Draft order with one line. The line is reserved later with applyReserve. */
  async function newOrder(
    t: Tenant,
    requested: number,
  ): Promise<{ orderId: string; lineId: string }> {
    const orderId = randomUUID();
    const lineId = randomUUID();
    await admin.query(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status, metadata)
       VALUES ($1,$2,$3,$4,'OUTBOUND','DRAFT','{}')`,
      [orderId, t.tenantId, t.warehouseId, `ORD-${randomUUID().slice(0, 12)}`],
    );
    await admin.query(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, status, requested_quantity, allocated_quantity, picked_quantity)
       VALUES ($1,$2,$3,$4,'PENDING',$5,0,0)`,
      [lineId, t.tenantId, orderId, t.productId, requested],
    );
    return { orderId, lineId };
  }

  /** Workflow state set directly: the confirm and start-picking commands are outside these tests. */
  async function setStatus(orderId: string, status: string): Promise<void> {
    await admin.query(`UPDATE orders SET status = $1 WHERE id = $2`, [status, orderId]);
  }

  async function reserve(t: Tenant, orderId: string, shortage: 'reject' | 'partial' = 'reject') {
    const client = await connection();
    try {
      return await inTx(client, (sql) =>
        applyReserve(sql, { tenantId: t.tenantId, orderId, policy: 'FIFO', shortage }),
      );
    } finally {
      await client.end();
      clients.splice(clients.indexOf(client), 1);
    }
  }

  async function stock(lotId: string) {
    const r = await admin.query(
      `SELECT quantity, reserved_quantity FROM inventory_items WHERE id = $1`,
      [lotId],
    );
    return { quantity: Number(r.rows[0].quantity), reserved: Number(r.rows[0].reserved_quantity) };
  }

  async function reservedBy(orderId: string, lotId: string): Promise<number> {
    const r = await admin.query(
      `SELECT COALESCE(SUM(quantity),0) AS q FROM order_reservations
       WHERE order_id = $1 AND inventory_item_id = $2 AND released = false`,
      [orderId, lotId],
    );
    return Number(r.rows[0].q);
  }

  async function line(lineId: string) {
    const r = await admin.query(
      `SELECT requested_quantity, allocated_quantity, picked_quantity FROM order_items WHERE id = $1`,
      [lineId],
    );
    return {
      requested: Number(r.rows[0].requested_quantity),
      allocated: Number(r.rows[0].allocated_quantity),
      picked: Number(r.rows[0].picked_quantity),
    };
  }

  async function orderStatus(orderId: string): Promise<string> {
    const r = await admin.query(`SELECT status FROM orders WHERE id = $1`, [orderId]);
    return r.rows[0].status;
  }

  async function shipped(orderId: string): Promise<number> {
    const r = await admin.query(
      `SELECT COALESCE(SUM(shipped_quantity),0) AS q FROM order_picks WHERE order_id = $1`,
      [orderId],
    );
    return Number(r.rows[0].q);
  }

  async function outbound(lotId: string): Promise<number> {
    const r = await admin.query(
      `SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_movements
       WHERE inventory_item_id = $1 AND type = 'OUTBOUND'`,
      [lotId],
    );
    return Number(r.rows[0].q);
  }

  function pickInput(
    t: Tenant,
    orderId: string,
    lineId: string,
    lotId: string,
    quantity: number,
    commandId = randomUUID(),
  ) {
    return {
      commandId,
      tenantId: t.tenantId,
      orderId,
      barcode: t.sku,
      quantity,
      orderItemId: lineId,
      inventoryItemId: lotId,
    };
  }

  async function pick(client: PgClient, input: ReturnType<typeof pickInput>) {
    return inTx(client, (sql) => applyPick(sql, input));
  }

  async function ship(
    client: PgClient,
    t: Tenant,
    orderId: string,
    options: { commandId?: string; quantity?: number; allowPartial?: boolean } = {},
  ) {
    return inTx(client, (sql) =>
      applyShip(sql, {
        commandId: options.commandId ?? randomUUID(),
        tenantId: t.tenantId,
        orderId,
        allowPartial: options.allowPartial ?? true,
        performedBy: t.userId,
        quantity: options.quantity,
      }),
    );
  }

  beforeAll(async () => {
    if (!enabled) return;
    admin = new Client(config());
    await admin.connect();
    clients.push(admin);
    const migrations = await admin.query(
      `SELECT name FROM typeorm_migrations WHERE name IN ('OrderPickShippedQuantity1710000000024','OrderPickShipmentReconcile1710000000025')`,
    );
    if (migrations.rowCount !== 2) {
      throw new Error(
        'Migrations 024 and 025 must be applied to the test database before these tests run.',
      );
    }
  }, 15000);

  afterAll(async () => {
    if (!enabled || !admin) return;
    for (const tenantId of tenants) {
      for (const table of [
        'order_shipments',
        'order_picks',
        'order_reservations',
        'inventory_movements',
        'order_items',
        'orders',
        'inventory_items',
        'products',
        'warehouses',
        'users',
      ]) {
        await admin.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await admin.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    }
    for (const client of clients) await client.end().catch(() => undefined);
  });

  it('migrated schema: the 023 and 025 pick guards are on order_picks', async () => {
    const guards = await admin.query(
      `SELECT conname FROM pg_constraint
       WHERE conrelid = 'order_picks'::regclass AND conname IN ('chk_order_picks_shipped','fk_order_picks_line_of_order')
       ORDER BY conname`,
    );
    expect(guards.rows.map((r) => r.conname)).toEqual([
      'chk_order_picks_shipped',
      'fk_order_picks_line_of_order',
    ]);
  });

  it('migrated schema: the database refuses shipped_quantity above the pick quantity', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 10);
    const { orderId, lineId } = await newOrder(t, 5);
    await reserve(t, orderId);
    await setStatus(orderId, 'IN_PICKING');
    await pick(await connection(), pickInput(t, orderId, lineId, lot, 5));
    await expect(
      admin.query(`UPDATE order_picks SET shipped_quantity = quantity + 1 WHERE order_id = $1`, [
        orderId,
      ]),
    ).rejects.toThrow(/chk_order_picks_shipped/);
  });

  it('scenario A: after A reserves 60 of 100, B reserves at most 40', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const a = await newOrder(t, 60);
    const b = await newOrder(t, 60);
    expect(await reserve(t, a.orderId)).toEqual({ reserved: 60, short: 0 });
    expect(await reserve(t, b.orderId, 'partial')).toEqual({ reserved: 40, short: 20 });
    expect(await stock(lot)).toEqual({ quantity: 100, reserved: 100 });
    expect(await reservedBy(a.orderId, lot)).toBe(60);
    expect(await reservedBy(b.orderId, lot)).toBe(40);
    await expect(reserve(t, (await newOrder(t, 1)).orderId)).rejects.toThrow(
      /Insufficient available quantity of .+: requested 1, available 0/,
    );
  });

  it('scenario B: with A holding 60 and B holding 40 of 100, A cannot pick or ship 70 and B cannot pick or ship 50', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const a = await newOrder(t, 60);
    const b = await newOrder(t, 50);
    expect(await reserve(t, a.orderId)).toEqual({ reserved: 60, short: 0 });
    expect(await reserve(t, b.orderId, 'partial')).toEqual({ reserved: 40, short: 10 });
    expect(await reservedBy(a.orderId, lot)).toBe(60);
    expect(await reservedBy(b.orderId, lot)).toBe(40);
    await setStatus(a.orderId, 'IN_PICKING');
    await setStatus(b.orderId, 'IN_PICKING');
    const client = await connection();
    // A may pick and ship at most its own 60. Pick is bounded by the line and by the allocation.
    await expect(pick(client, pickInput(t, a.orderId, a.lineId, lot, 70))).rejects.toThrow(
      /exceeds the line/,
    );
    await pick(client, pickInput(t, a.orderId, a.lineId, lot, 60));
    await expect(ship(client, t, a.orderId, { quantity: 70 })).rejects.toThrow(/no greater than/);
    // B has 50 requested but only 40 allocated: the 41st unit is refused by the allocation.
    await expect(pick(client, pickInput(t, b.orderId, b.lineId, lot, 50))).rejects.toThrow(
      /allocated quantity/,
    );
    await pick(client, pickInput(t, b.orderId, b.lineId, lot, 40));
    await expect(ship(client, t, b.orderId, { quantity: 50 })).rejects.toThrow(/no greater than/);
    expect(await stock(lot)).toEqual({ quantity: 100, reserved: 100 });
  });

  it('scenario C: A (60 reserved) ships 40: physical -40, reservation -40, remaining quantity -40, shipped +40, movement recorded, not SHIPPED', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const a = await newOrder(t, 60);
    await reserve(t, a.orderId);
    await setStatus(a.orderId, 'IN_PICKING');
    const client = await connection();
    await pick(client, pickInput(t, a.orderId, a.lineId, lot, 40));
    const result = await ship(client, t, a.orderId, { quantity: 40 });
    expect(result).toEqual({ deducted: 40, status: 'IN_PICKING' });
    expect(await stock(lot)).toEqual({ quantity: 60, reserved: 20 });
    expect(await reservedBy(a.orderId, lot)).toBe(20);
    const l = await line(a.lineId);
    expect(l.requested - (await shipped(a.orderId))).toBe(20);
    expect(await shipped(a.orderId)).toBe(40);
    expect(await outbound(lot)).toBe(40);
    expect(await orderStatus(a.orderId)).toBe('IN_PICKING');
  });

  it('scenario D: two orders reserve concurrently against the same 100 units without over-allocation', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 80);
    const y = await newOrder(t, 80);
    const clientX = await connection();
    const clientY = await connection();
    const results = await Promise.allSettled([
      inTx(clientX, (sql) =>
        applyReserve(sql, {
          tenantId: t.tenantId,
          orderId: x.orderId,
          policy: 'FIFO',
          shortage: 'partial',
        }),
      ),
      inTx(clientY, (sql) =>
        applyReserve(sql, {
          tenantId: t.tenantId,
          orderId: y.orderId,
          policy: 'FIFO',
          shortage: 'partial',
        }),
      ),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const total = (await reservedBy(x.orderId, lot)) + (await reservedBy(y.orderId, lot));
    const s = await stock(lot);
    expect(total).toBe(100);
    expect(s).toEqual({ quantity: 100, reserved: 100 });
    expect(s.reserved).toBeLessThanOrEqual(s.quantity);
  });

  it('scenario D: two shipments race for the same 100 picked units on one lot: stock never goes negative', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 100);
    await reserve(t, x.orderId);
    await setStatus(x.orderId, 'IN_PICKING');
    const setup = await connection();
    await pick(setup, pickInput(t, x.orderId, x.lineId, lot, 100));
    const c1 = await connection();
    const c2 = await connection();
    const results = await Promise.allSettled([
      ship(c1, t, x.orderId, { quantity: 100, allowPartial: true }),
      ship(c2, t, x.orderId, { quantity: 100, allowPartial: true }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    expect(await stock(lot)).toEqual({ quantity: 0, reserved: 0 });
    expect(await shipped(x.orderId)).toBe(100);
    expect(await outbound(lot)).toBe(100);
  });

  it('scenario E: a repeated shipment command id reduces stock once', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 100);
    await reserve(t, x.orderId);
    await setStatus(x.orderId, 'IN_PICKING');
    const client = await connection();
    await pick(client, pickInput(t, x.orderId, x.lineId, lot, 100));
    const commandId = randomUUID();
    const first = await ship(client, t, x.orderId, { commandId, quantity: 40 });
    const second = await ship(client, t, x.orderId, { commandId, quantity: 40 });
    expect(first.deducted).toBe(40);
    expect(second.deducted).toBe(0);
    expect(await stock(lot)).toEqual({ quantity: 60, reserved: 60 });
    expect(await shipped(x.orderId)).toBe(40);
  });

  it('two connections send the same shipment command id at once: one reduction only', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 100);
    await reserve(t, x.orderId);
    await setStatus(x.orderId, 'IN_PICKING');
    await pick(await connection(), pickInput(t, x.orderId, x.lineId, lot, 100));
    const commandId = randomUUID();
    const results = await Promise.allSettled([
      ship(await connection(), t, x.orderId, { commandId, quantity: 60 }),
      ship(await connection(), t, x.orderId, { commandId, quantity: 60 }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const deducted = results.map((r) => (r.status === 'fulfilled' ? r.value.deducted : -1)).sort();
    expect(deducted).toEqual([0, 60]);
    expect(await stock(lot)).toEqual({ quantity: 40, reserved: 40 });
    expect(await shipped(x.orderId)).toBe(60);
  });

  it('two different shipment commands race for the same unshipped units: exactly one ships 60', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 100);
    await reserve(t, x.orderId);
    await setStatus(x.orderId, 'IN_PICKING');
    await pick(await connection(), pickInput(t, x.orderId, x.lineId, lot, 100));
    const results = await Promise.allSettled([
      ship(await connection(), t, x.orderId, { quantity: 60 }),
      ship(await connection(), t, x.orderId, { quantity: 60 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await stock(lot)).toEqual({ quantity: 40, reserved: 40 });
    expect(await shipped(x.orderId)).toBe(60);
  });

  it('partial fulfilment of 100: pick 40, pick 60 (PICKED), ship 40 (not SHIPPED), ship 60 (SHIPPED)', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 100);
    await reserve(t, x.orderId);
    await setStatus(x.orderId, 'IN_PICKING');
    const client = await connection();

    await pick(client, pickInput(t, x.orderId, x.lineId, lot, 40));
    expect(await line(x.lineId)).toEqual({ requested: 100, allocated: 100, picked: 40 });
    expect(await orderStatus(x.orderId)).toBe('IN_PICKING');

    await pick(client, pickInput(t, x.orderId, x.lineId, lot, 60));
    expect(await line(x.lineId)).toEqual({ requested: 100, allocated: 100, picked: 100 });
    expect(await orderStatus(x.orderId)).toBe('PICKED');

    const first = await ship(client, t, x.orderId, { quantity: 40 });
    expect(first).toEqual({ deducted: 40, status: 'PICKED' });
    expect(await orderStatus(x.orderId)).toBe('PICKED');
    expect(await stock(lot)).toEqual({ quantity: 60, reserved: 60 });
    expect(await reservedBy(x.orderId, lot)).toBe(60);
    expect(await shipped(x.orderId)).toBe(40);
    const partialRows = await admin.query(
      `SELECT partial, deducted FROM order_shipments WHERE order_id = $1 ORDER BY deducted`,
      [x.orderId],
    );
    expect(partialRows.rows).toEqual([{ partial: true, deducted: 40 }]);

    const second = await ship(client, t, x.orderId, { quantity: 60 });
    expect(second).toEqual({ deducted: 60, status: 'SHIPPED' });
    expect(await orderStatus(x.orderId)).toBe('SHIPPED');
    expect(await stock(lot)).toEqual({ quantity: 0, reserved: 0 });
    expect(await reservedBy(x.orderId, lot)).toBe(0);
    expect(await shipped(x.orderId)).toBe(100);
    expect(await outbound(lot)).toBe(100);
    const rows = await admin.query(
      `SELECT partial, deducted FROM order_shipments WHERE order_id = $1 ORDER BY deducted`,
      [x.orderId],
    );
    expect(rows.rows).toEqual([
      { partial: true, deducted: 40 },
      { partial: false, deducted: 60 },
    ]);
  });

  it('a pick above the allocated quantity is refused with a domain error, not a raw CHECK failure', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 30);
    const x = await newOrder(t, 50);
    await reserve(t, x.orderId, 'partial');
    await setStatus(x.orderId, 'IN_PICKING');
    await expect(
      pick(await connection(), pickInput(t, x.orderId, x.lineId, lot, 31)),
    ).rejects.toThrow(/exceeds the allocated quantity/);
  });

  it('a shipment above the unshipped picked quantity is refused and changes nothing', async () => {
    const t = await newTenant();
    const lot = await newLot(t, 100);
    const x = await newOrder(t, 100);
    await reserve(t, x.orderId);
    await setStatus(x.orderId, 'IN_PICKING');
    const client = await connection();
    await pick(client, pickInput(t, x.orderId, x.lineId, lot, 40));
    await expect(ship(client, t, x.orderId, { quantity: 41 })).rejects.toThrow(/no greater than/);
    expect(await stock(lot)).toEqual({ quantity: 100, reserved: 100 });
    expect(await shipped(x.orderId)).toBe(0);
  });
});
