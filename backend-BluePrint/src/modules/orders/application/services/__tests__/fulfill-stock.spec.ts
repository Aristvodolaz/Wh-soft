import { applyPick, applyShip } from '../fulfill-stock';
import { applyCancel, applyCloseRemainder } from '../order-commands';
import { Sql } from '../../../../inventory/application/services/stock-move';

// In-memory stand-in for the SQL layer. Each handler matches one statement shape used by the
// services and applies the same effect, so tests check real behaviour, not call order.
// Synthetic ids only.

type Row = Record<string, any>;

const TENANT = 'tenant-1';
const WH = 'wh-1';
const PRODUCT = 'product-1';
const CELL = 'cell-1';
const ORDER = 'order-1';
const LINE = 'line-1';
const STOCK = 'stock-1';
const RES = 'res-1';
const USER = 'user-1';

function fakeDb(seed: { requested: number; reserved: number; stockQty: number; status?: string }) {
  const db = {
    order: {
      id: ORDER,
      tenant_id: TENANT,
      warehouse_id: WH,
      type: 'OUTBOUND',
      status: seed.status ?? 'IN_PICKING',
    },
    products: [{ id: PRODUCT, tenant_id: TENANT, sku: 'SKU-100', barcode: 'EAN-100' }],
    order_items: [
      {
        id: LINE,
        tenant_id: TENANT,
        order_id: ORDER,
        product_id: PRODUCT,
        requested_quantity: seed.requested,
        allocated_quantity: seed.requested,
        picked_quantity: 0,
        status: 'ALLOCATED',
      },
    ] as Row[],
    order_picks: [] as Row[],
    order_shipments: [] as Row[],
    inventory_items: [
      {
        id: STOCK,
        tenant_id: TENANT,
        warehouse_id: WH,
        product_id: PRODUCT,
        cell_id: CELL,
        lot_number: 'LOT-A',
        quantity: seed.stockQty,
        reserved_quantity: seed.reserved,
      },
    ] as Row[],
    order_reservations: [
      {
        id: RES,
        tenant_id: TENANT,
        order_id: ORDER,
        order_item_id: LINE,
        inventory_item_id: STOCK,
        quantity: seed.reserved,
        released: false,
      },
    ] as Row[],
    inventory_movements: [] as Row[],
  };

  const stock = () => db.inventory_items[0];

  function run(text: string, p: unknown[]): Row[] {
    const q = text.replace(/\s+/g, ' ');
    const o = db.order;
    if (/SELECT status, warehouse_id FROM orders/.test(q))
      return [{ status: o.status, warehouse_id: o.warehouse_id }];
    if (/SELECT status, type, warehouse_id FROM orders/.test(q))
      return [{ status: o.status, type: o.type, warehouse_id: o.warehouse_id }];
    if (/^SELECT type, status FROM orders/.test(q)) return [{ type: o.type, status: o.status }];
    if (/AS accepted, .* AS shipped$/.test(q)) {
      return [
        { accepted: 0, shipped: db.order_picks.reduce((sum, k) => sum + k.shipped_quantity, 0) },
      ];
    }
    if (/UPDATE orders SET status = 'SHIPPED', shipped_at = COALESCE/.test(q)) {
      o.status = 'SHIPPED';
      return [];
    }
    if (/SELECT id, status FROM orders/.test(q)) return [{ id: o.id, status: o.status }];
    if (/SELECT order_id AS "orderId" FROM order_shipments/.test(q)) {
      return db.order_shipments.filter((s) => s.id === p[0]).map((s) => ({ orderId: s.order_id }));
    }
    if (/SELECT order_id AS "orderId", order_item_id/.test(q)) {
      return db.order_picks
        .filter((s) => s.id === p[0])
        .map((s) => ({
          orderId: s.order_id,
          orderItemId: s.order_item_id,
          inventoryItemId: s.inventory_item_id,
          cellId: s.cell_id,
          lotNumber: s.lot_number,
          quantity: s.quantity,
        }));
    }
    if (/SELECT picked_quantity AS picked FROM order_items/.test(q)) {
      return db.order_items
        .filter((i) => i.id === p[0])
        .map((i) => ({ picked: i.picked_quantity }));
    }
    if (/FROM order_items oi JOIN products/.test(q)) {
      return db.order_items
        .filter((i) => i.order_id === p[0] && (p[2] == null || i.id === p[2]))
        .map((i) => {
          const pr = db.products.find((x) => x.id === i.product_id)!;
          return {
            id: i.id,
            product_id: i.product_id,
            requested_quantity: i.requested_quantity,
            picked_quantity: i.picked_quantity,
            allocated_quantity: i.allocated_quantity,
            sku: pr.sku,
            barcode: pr.barcode,
          };
        });
    }
    if (/SELECT id, cell_id, lot_number, quantity FROM inventory_items/.test(q)) {
      return db.inventory_items
        .filter(
          (s) =>
            s.warehouse_id === p[1] &&
            s.product_id === p[2] &&
            s.quantity > 0 &&
            (p[3] == null || s.id === p[3]) &&
            (p[4] == null || s.cell_id === p[4]) &&
            (p[5] == null || s.lot_number === p[5]),
        )
        .map((s) => ({
          id: s.id,
          cell_id: s.cell_id,
          lot_number: s.lot_number,
          quantity: s.quantity,
        }));
    }
    if (/^SELECT i\.quantity - i\.reserved_quantity .* AS free/.test(q)) {
      const s = db.inventory_items.find((x) => x.id === p[0])!;
      const held = db.order_reservations.filter(
        (r) => r.order_id === p[1] && r.inventory_item_id === s.id && !r.released,
      );
      const waiting = db.order_picks.filter(
        (k) => k.order_id === p[1] && k.inventory_item_id === s.id,
      );
      return [
        {
          free:
            s.quantity -
            s.reserved_quantity +
            held.reduce((sum, r) => sum + r.quantity, 0) -
            waiting.reduce((sum, k) => sum + k.quantity - k.shipped_quantity, 0),
        },
      ];
    }
    if (/^INSERT INTO order_picks/.test(q)) {
      if (db.order_picks.some((r) => r.id === p[0]))
        throw new Error('duplicate key value violates unique constraint "pk_order_picks"');
      db.order_picks.push({
        id: p[0],
        tenant_id: p[1],
        order_id: p[2],
        order_item_id: p[3],
        inventory_item_id: p[4],
        cell_id: p[5],
        lot_number: p[6],
        quantity: p[7],
        barcode: p[8],
        shipped_quantity: 0,
        seq: db.order_picks.length,
      });
      return [];
    }
    if (/UPDATE order_items SET picked_quantity = picked_quantity \+ \$1/.test(q)) {
      const i = db.order_items.find((x) => x.id === p[1] && x.tenant_id === p[2]);
      if (!i || i.picked_quantity + Number(p[0]) > i.requested_quantity) return [];
      i.picked_quantity += Number(p[0]);
      if (i.picked_quantity === i.requested_quantity) i.status = 'PICKED';
      return [{ picked: i.picked_quantity }];
    }
    if (/COUNT\(\*\) AS open FROM order_items/.test(q)) {
      return [
        { open: db.order_items.filter((i) => i.picked_quantity < i.requested_quantity).length },
      ];
    }
    if (/UPDATE orders SET updated_at = now\(\)/.test(q)) return [];
    if (/UPDATE orders SET status = 'PICKED'/.test(q)) {
      if (o.status === 'IN_PICKING') o.status = 'PICKED';
      return [];
    }
    if (/COALESCE\(SUM\(requested_quantity\)/.test(q)) {
      return [
        {
          requested: db.order_items.reduce((s, i) => s + i.requested_quantity, 0),
          picked: db.order_items.reduce((s, i) => s + i.picked_quantity, 0),
        },
      ];
    }
    if (/AS picked_units/.test(q)) {
      const mine = db.order_picks.filter((pk) => pk.order_id === p[0]);
      return [
        {
          picked_units: mine.reduce((s, pk) => s + pk.quantity, 0),
          shipped_units: mine.reduce((s, pk) => s + pk.shipped_quantity, 0),
        },
      ];
    }
    if (/SELECT id, inventory_item_id, quantity, shipped_quantity FROM order_picks/.test(q)) {
      return db.order_picks
        .filter((pk) => pk.order_id === p[0] && pk.shipped_quantity < pk.quantity)
        .sort((a, b) => a.seq - b.seq)
        .map((pk) => ({
          id: pk.id,
          inventory_item_id: pk.inventory_item_id,
          quantity: pk.quantity,
          shipped_quantity: pk.shipped_quantity,
        }));
    }
    if (/SELECT id, quantity, reserved_quantity FROM inventory_items/.test(q)) {
      return db.inventory_items
        .filter((s) => s.id === p[0])
        .map((s) => ({ id: s.id, quantity: s.quantity, reserved_quantity: s.reserved_quantity }));
    }
    if (/SELECT id, quantity FROM order_reservations/.test(q)) {
      return db.order_reservations
        .filter((r) => r.order_id === ORDER && r.inventory_item_id === p[2] && !r.released)
        .map((r) => ({ id: r.id, quantity: r.quantity }));
    }
    if (/UPDATE order_reservations SET quantity = quantity - \$1/.test(q)) {
      const r = db.order_reservations.find((x) => x.id === p[1]);
      if (r) {
        r.quantity -= Number(p[0]);
        r.released = r.quantity === 0;
      }
      return [];
    }
    if (
      /UPDATE inventory_items SET quantity = quantity - \$1, reserved_quantity = reserved_quantity - \$2/.test(
        q,
      )
    ) {
      const s = db.inventory_items.find((x) => x.id === p[2]);
      if (!s || s.quantity < Number(p[0]) || s.reserved_quantity < Number(p[1])) return [];
      s.quantity -= Number(p[0]);
      s.reserved_quantity -= Number(p[1]);
      return [{ id: s.id }];
    }
    if (/^INSERT INTO inventory_movements/.test(q)) {
      db.inventory_movements.push({ type: 'OUTBOUND', quantity: p[1] });
      return [];
    }
    if (/UPDATE order_picks SET shipped_quantity = shipped_quantity \+ \$1/.test(q)) {
      const pk = db.order_picks.find(
        (x) => x.id === p[1] && x.shipped_quantity + Number(p[0]) <= x.quantity,
      );
      if (!pk) return [];
      pk.shipped_quantity += Number(p[0]);
      return [{ id: pk.id }];
    }
    if (/^INSERT INTO order_shipments/.test(q)) {
      db.order_shipments.push({
        id: p[0],
        tenant_id: p[1],
        order_id: p[2],
        deducted: p[3],
        partial: p[4],
      });
      return [];
    }
    if (/UPDATE orders SET status = 'SHIPPED'/.test(q)) {
      if (o.status !== p[2]) return [];
      o.status = 'SHIPPED';
      return [{ id: o.id }];
    }
    // cancel path (order-commands.ts)
    if (/SELECT id, inventory_item_id, quantity FROM order_reservations/.test(q)) {
      return db.order_reservations
        .filter((r) => r.order_id === ORDER && !r.released)
        .map((r) => ({ id: r.id, inventory_item_id: r.inventory_item_id, quantity: r.quantity }));
    }
    if (/UPDATE inventory_items SET reserved_quantity = reserved_quantity - \$1/.test(q)) {
      const s = db.inventory_items.find((x) => x.id === p[1]);
      if (!s || s.reserved_quantity < Number(p[0])) return [];
      s.reserved_quantity -= Number(p[0]);
      return [{ id: s.id }];
    }
    if (/UPDATE order_reservations SET released = true/.test(q)) {
      const r = db.order_reservations.find((x) => x.id === p[0] && !x.released);
      if (r) r.released = true;
      return [];
    }
    if (/UPDATE orders SET status = 'CANCELLED'/.test(q)) {
      if (o.status !== p[2]) return [];
      o.status = 'CANCELLED';
      return [{ id: o.id }];
    }
    throw new Error(`fake db: unhandled statement: ${q}`);
  }

  const sql: Sql = { query: async (text, params = []) => run(text, params) };
  return { db, sql, stock };
}

const PICK_1 = 'pick-cmd-1';
const PICK_2 = 'pick-cmd-2';
const SHIP_1 = 'ship-cmd-1';
const SHIP_2 = 'ship-cmd-2';

const pick = (sql: Sql, commandId: string, quantity: number) =>
  applyPick(sql, {
    commandId,
    tenantId: TENANT,
    orderId: ORDER,
    barcode: 'SKU-100',
    quantity,
    orderItemId: LINE,
    inventoryItemId: STOCK,
    cellId: CELL,
    lotNumber: 'LOT-A',
  });

const ship = (sql: Sql, commandId: string, allowPartial: boolean) =>
  applyShip(sql, { commandId, tenantId: TENANT, orderId: ORDER, allowPartial, performedBy: USER });

describe('fulfill-stock: partial pick and ship (100 ordered)', () => {
  it('keeps the order IN_PICKING after 40 of 100 and sets PICKED only when the sum reaches 100', async () => {
    const { db, sql } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });

    await pick(sql, PICK_1, 40);
    expect(db.order.status).toBe('IN_PICKING');
    expect(db.order_items[0].picked_quantity).toBe(40);
    expect(db.order_items[0].status).toBe('ALLOCATED');

    const second = await pick(sql, PICK_2, 60);
    expect(second.pickedTotal).toBe(100);
    expect(db.order.status).toBe('PICKED');
    expect(db.order_items[0].picked_quantity).toBe(100);
    expect(db.order_items[0].status).toBe('PICKED');
  });

  it('rejects a pick that would exceed the requested quantity', async () => {
    const { sql } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);
    await expect(pick(sql, PICK_2, 61)).rejects.toThrow(/exceeds the line/);
  });

  it('partial ship of 40 deducts 40 from stock, releases only that reservation, and does not set SHIPPED', async () => {
    const { db, sql, stock } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);

    const result = await ship(sql, SHIP_1, true);

    expect(result).toEqual({ deducted: 40, status: 'IN_PICKING' });
    expect(stock().quantity).toBe(60);
    expect(stock().reserved_quantity).toBe(60);
    expect(db.order.status).toBe('IN_PICKING');
    expect(db.order.status).not.toBe('SHIPPED');
    expect(db.order_shipments).toEqual([
      expect.objectContaining({ id: SHIP_1, deducted: 40, partial: true }),
    ]);
    expect(db.inventory_movements).toEqual([{ type: 'OUTBOUND', quantity: 40 }]);
  });

  it('completes the order: 40 shipped, then 60 picked and shipped, sets SHIPPED once with 100 deducted in total', async () => {
    const { db, sql, stock } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);
    await ship(sql, SHIP_1, true);
    await pick(sql, PICK_2, 60);
    expect(db.order.status).toBe('PICKED');

    const last = await ship(sql, SHIP_2, false);

    expect(last).toEqual({ deducted: 60, status: 'SHIPPED' });
    expect(db.order.status).toBe('SHIPPED');
    expect(stock().quantity).toBe(0);
    expect(stock().reserved_quantity).toBe(0);
    expect(db.order_shipments.map((s) => s.deducted)).toEqual([40, 60]);
    expect(db.inventory_movements.reduce((s, m) => s + m.quantity, 0)).toBe(100);
  });

  it('refuses a partial ship when allowPartial is false', async () => {
    const { db, sql, stock } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);
    await expect(ship(sql, SHIP_1, false)).rejects.toThrow(/Incomplete order cannot be shipped/);
    expect(stock().quantity).toBe(100);
    expect(db.order_shipments).toHaveLength(0);
  });
});

describe('fulfill-stock: idempotency by command id', () => {
  it('a repeated pick command id creates no second pick and no second effect', async () => {
    const { db, sql } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);

    const again = await pick(sql, PICK_1, 40);

    expect(db.order_picks).toHaveLength(1);
    expect(db.order_items[0].picked_quantity).toBe(40);
    expect(again.quantity).toBe(0);
    expect(again.pickedTotal).toBe(40);
  });

  it('a repeated ship command id deducts nothing and leaves the order status unchanged', async () => {
    const { db, sql, stock } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);
    await ship(sql, SHIP_1, true);

    const again = await ship(sql, SHIP_1, true);

    expect(again).toEqual({ deducted: 0, status: 'IN_PICKING' });
    expect(stock().quantity).toBe(60);
    expect(db.order_shipments).toHaveLength(1);
    expect(db.inventory_movements).toHaveLength(1);
  });

  it('rejects reuse of a pick command id for a different order', async () => {
    const { db, sql } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);
    db.order_picks[0].order_id = 'other-order';
    await expect(pick(sql, PICK_1, 40)).rejects.toThrow(/already used for another order/);
  });
});

describe('fulfill-stock: cancel and close release only remaining reservations', () => {
  it('after a partial ship of 40, cancel is refused; closing releases the remaining 60 and leaves shipped stock deducted', async () => {
    const { db, sql, stock } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);
    await ship(sql, SHIP_1, true);

    await expect(applyCancel(sql, { tenantId: TENANT, orderId: ORDER })).rejects.toThrow(
      /уже отгружено 40 шт/,
    );
    expect(stock().reserved_quantity).toBe(60);
    await applyCloseRemainder(sql, { tenantId: TENANT, orderId: ORDER, performedBy: USER });

    expect(db.order.status).toBe('SHIPPED');
    expect(stock().reserved_quantity).toBe(0);
    expect(stock().quantity).toBe(60);
    expect(db.order_reservations[0]).toMatchObject({ released: true });
  });

  it('a cancel before any ship releases the full reservation', async () => {
    const { db, sql, stock } = fakeDb({ requested: 100, reserved: 100, stockQty: 100 });
    await pick(sql, PICK_1, 40);

    await applyCancel(sql, { tenantId: TENANT, orderId: ORDER });

    expect(db.order.status).toBe('CANCELLED');
    expect(stock().reserved_quantity).toBe(0);
    expect(stock().quantity).toBe(100);
  });

  it('does not let a ship consume another order reservation on the same lot', async () => {
    // Stock 10, reserved 10, but all 10 belong to another order; this order holds no reservation.
    const { db, sql, stock } = fakeDb({ requested: 5, reserved: 10, stockQty: 10 });
    db.order_reservations[0].order_id = 'other-order';
    await expect(pick(sql, PICK_1, 5)).rejects.toThrow(/reserved for another order/);

    // A pick made before that check existed must still not ship the other order's goods.
    db.order_reservations[0].order_id = ORDER;
    await pick(sql, PICK_1, 5);
    db.order_reservations[0].order_id = 'other-order';
    await expect(ship(sql, SHIP_1, false)).rejects.toThrow(/available stock/);
    expect(stock().quantity).toBe(10);
    expect(stock().reserved_quantity).toBe(10);
  });
});
