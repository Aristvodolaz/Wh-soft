import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { barcodeForms } from '../../../inventory/application/services/barcode';
import { Sql } from '../../../inventory/application/services/stock-move';
import { releaseReservations } from './order-commands';

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export interface PickResult {
  orderItemId: string;
  inventoryItemId: string;
  cellId: string | null;
  lotNumber: string | null;
  quantity: number;
  pickedTotal: number;
}

/**
 * Save one pick. Lock order: orders, then order_items, then inventory_items (same as reserve and cancel).
 * Every command takes the order row lock first, so the idempotency check below cannot race.
 * PICKED is set only when every line has picked_quantity equal to requested_quantity.
 */
export async function applyPick(
  sql: Sql,
  input: {
    commandId: string;
    tenantId: string;
    orderId: string;
    barcode: string;
    quantity: number;
    orderItemId?: string | null;
    inventoryItemId?: string | null;
    cellId?: string | null;
    lotNumber?: string | null;
  },
): Promise<PickResult> {
  const orders = list<{ status: string; warehouse_id: string }>(
    await sql.query(
      `SELECT status, warehouse_id FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);

  const saved = list<{
    orderId: string;
    orderItemId: string;
    inventoryItemId: string;
    cellId: string | null;
    lotNumber: string | null;
    quantity: number | string;
  }>(
    await sql.query(
      `SELECT order_id AS "orderId", order_item_id AS "orderItemId", inventory_item_id AS "inventoryItemId",
              cell_id AS "cellId", lot_number AS "lotNumber", quantity
       FROM order_picks WHERE id = $1 AND tenant_id = $2`,
      [input.commandId, input.tenantId],
    ),
  );
  if (saved[0]) {
    if (String(saved[0].orderId).toLowerCase() !== input.orderId.toLowerCase()) {
      throw AppException.conflict('Command id was already used for another order');
    }
    // Repeated command: no new effect. quantity is 0 because nothing new was applied.
    const current = list<{ picked: number | string }>(
      await sql.query(
        `SELECT picked_quantity AS picked FROM order_items WHERE id = $1 AND tenant_id = $2`,
        [saved[0].orderItemId, input.tenantId],
      ),
    );
    return {
      orderItemId: saved[0].orderItemId,
      inventoryItemId: saved[0].inventoryItemId,
      cellId: saved[0].cellId,
      lotNumber: saved[0].lotNumber,
      quantity: 0,
      pickedTotal: Number(current[0]?.picked ?? 0),
    };
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    throw AppException.unprocessable('Pick quantity must be a positive integer');
  }
  if (order.status !== 'IN_PICKING') throw AppException.unprocessable('Order is not in picking');
  const code = input.barcode.trim();
  const lines = list<{
    id: string;
    product_id: string;
    requested_quantity: number | string;
    picked_quantity: number | string;
    allocated_quantity: number | string;
    sku: string;
    barcode: string | null;
  }>(
    await sql.query(
      `SELECT oi.id, oi.product_id, oi.requested_quantity, oi.picked_quantity, oi.allocated_quantity, p.sku, p.barcode
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
       WHERE oi.order_id = $1 AND oi.tenant_id = $2
         AND ($3::uuid IS NULL OR oi.id = $3::uuid)
       ORDER BY oi.id
       FOR UPDATE OF oi`,
      [input.orderId, input.tenantId, input.orderItemId ?? null],
    ),
  );
  let line = lines.find(
    (item) => item.sku === code || (item.barcode && barcodeForms(code).includes(item.barcode)),
  );
  if (!line) {
    // An article saved by an old version with spaces around it; two products under one trimmed article are no match.
    const same = list<{ id: string }>(
      await sql.query(`SELECT id FROM products WHERE tenant_id = $1 AND sku_trimmed = $2 LIMIT 2`, [
        input.tenantId,
        code,
      ]),
    );
    if (same.length === 1) line = lines.find((item) => item.product_id === same[0].id);
  }
  if (!line) throw AppException.unprocessable('Scan does not match an order line');
  const picked = Number(line.picked_quantity);
  const requested = Number(line.requested_quantity);
  if (picked + input.quantity > requested) {
    throw AppException.unprocessable('Pick quantity exceeds the line');
  }
  // order_items CHECK picked <= allocated would fail raw; refuse the pick with a domain error instead.
  if (picked + input.quantity > Number(line.allocated_quantity)) {
    throw AppException.unprocessable('Pick quantity exceeds the allocated quantity');
  }
  // Without an explicit lot take the one reserved for this line (FIFO/FEFO chose it), not just any row.
  const stocks = list<{
    id: string;
    cell_id: string | null;
    lot_number: string | null;
    quantity: number | string;
  }>(
    await sql.query(
      // Locked by id, as the reserve does, and only then sorted: two orders prefer different lots of one product.
      `WITH locked AS MATERIALIZED (
         SELECT id, cell_id, lot_number, quantity FROM inventory_items
         WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3
           AND ($4::uuid IS NULL OR id = $4::uuid)
           AND ($5::uuid IS NULL OR cell_id = $5::uuid)
           AND ($6::varchar IS NULL OR lot_number = $6::varchar)
           AND quantity > 0
         ORDER BY id FOR UPDATE)
       SELECT id, cell_id, lot_number, quantity FROM locked i
       ORDER BY LEAST($8::int,
         COALESCE((SELECT SUM(r.quantity) FROM order_reservations r
                   WHERE r.order_item_id = $7 AND r.inventory_item_id = i.id AND r.released = false), 0)
         - COALESCE((SELECT SUM(k.quantity - k.shipped_quantity) FROM order_picks k
                     WHERE k.order_item_id = $7 AND k.inventory_item_id = i.id), 0)) DESC, id`,
      [
        input.tenantId,
        order.warehouse_id,
        line.product_id,
        input.inventoryItemId ?? null,
        input.cellId ?? null,
        input.lotNumber ?? null,
        line.id,
        input.quantity,
      ],
    ),
  );
  const stock = stocks[0];
  if (!stock) throw AppException.unprocessable('No stock matches the lot and cell');
  if (Number(stock.quantity) < input.quantity) {
    throw AppException.unprocessable('Pick quantity exceeds the stock');
  }
  // Goods reserved for other orders stay theirs: shipping them would be refused later, with no way to undo the pick.
  const [mine] = list<{ free: number | string }>(
    await sql.query(
      `SELECT i.quantity - i.reserved_quantity
              + COALESCE((SELECT SUM(r.quantity) FROM order_reservations r
                          WHERE r.order_id = $2 AND r.inventory_item_id = i.id AND r.released = false), 0)
              - COALESCE((SELECT SUM(k.quantity - k.shipped_quantity) FROM order_picks k
                          WHERE k.order_id = $2 AND k.inventory_item_id = i.id), 0) AS free
       FROM inventory_items i WHERE i.id = $1 AND i.tenant_id = $3`,
      [stock.id, input.orderId, input.tenantId],
    ),
  );
  if (Number(mine?.free ?? 0) < input.quantity) {
    throw AppException.unprocessable('This lot is reserved for another order');
  }
  await sql.query(
    `INSERT INTO order_picks (
       id, tenant_id, order_id, order_item_id, inventory_item_id, cell_id, lot_number, quantity, barcode
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      input.commandId,
      input.tenantId,
      input.orderId,
      line.id,
      stock.id,
      stock.cell_id,
      stock.lot_number,
      input.quantity,
      code,
    ],
  );
  // The guard keeps picked_quantity <= requested_quantity even if the check above is bypassed.
  const updated = list<{ picked: number | string }>(
    await sql.query(
      `UPDATE order_items
       SET picked_quantity = picked_quantity + $1,
           status = CASE WHEN picked_quantity + $1 = requested_quantity THEN 'PICKED' ELSE status END
       WHERE id = $2 AND tenant_id = $3 AND picked_quantity + $1 <= requested_quantity
       RETURNING picked_quantity AS picked`,
      [input.quantity, line.id, input.tenantId],
    ),
  );
  if (!updated.length) throw AppException.unprocessable('Pick quantity exceeds the line');

  const open = list<{ open: number | string }>(
    await sql.query(
      `SELECT COUNT(*) AS open FROM order_items
       WHERE order_id = $1 AND tenant_id = $2 AND picked_quantity < requested_quantity`,
      [input.orderId, input.tenantId],
    ),
  );
  if (Number(open[0]?.open ?? 0) === 0) {
    await sql.query(
      `UPDATE orders SET status = 'PICKED' WHERE id = $1 AND tenant_id = $2 AND status = 'IN_PICKING'`,
      [input.orderId, input.tenantId],
    );
  } else {
    // The exchange feed follows orders.updated_at.
    await sql.query(`UPDATE orders SET updated_at = now() WHERE id = $1 AND tenant_id = $2`, [
      input.orderId,
      input.tenantId,
    ]);
  }
  return {
    orderItemId: line.id,
    inventoryItemId: stock.id,
    cellId: stock.cell_id,
    lotNumber: stock.lot_number,
    quantity: input.quantity,
    pickedTotal: picked + input.quantity,
  };
}

/**
 * Ship picked units that have not shipped yet, once per command id.
 * `quantity` is how many units this command ships. Omitted means every picked unit not yet shipped.
 * Units are allocated to picks in pick order (created_at, id), so the shipped total is always a prefix of the picks.
 * Stock is reduced per lot. Only this order's reservations on the lot are consumed; shipping may
 * not take a reservation held by another order.
 * The order becomes SHIPPED only when shipped units reach the requested quantity. Whatever it still holds
 * then (another lot was picked instead of the reserved one) is released, or that stock would stay locked.
 * Lock order: orders, then inventory_items (ascending id), then order_reservations per lot.
 */
export async function applyShip(
  sql: Sql,
  input: {
    commandId: string;
    tenantId: string;
    orderId: string;
    allowPartial: boolean;
    performedBy: string;
    quantity?: number | null;
  },
): Promise<{ deducted: number; status: string }> {
  const orders = list<{ status: string; type: string; warehouse_id: string }>(
    await sql.query(
      `SELECT status, type, warehouse_id FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);

  const existing = list<{ orderId: string }>(
    await sql.query(
      `SELECT order_id AS "orderId" FROM order_shipments WHERE id = $1 AND tenant_id = $2`,
      [input.commandId, input.tenantId],
    ),
  );
  if (existing[0]) {
    if (String(existing[0].orderId).toLowerCase() !== input.orderId.toLowerCase()) {
      throw AppException.conflict('Command id was already used for another order');
    }
    return { deducted: 0, status: order.status };
  }
  if (order.status === 'SHIPPED') throw AppException.unprocessable('Order is already shipped');
  if (!['IN_PICKING', 'PICKED', 'PACKED'].includes(order.status)) {
    throw AppException.unprocessable('Order cannot be shipped from this status');
  }
  const totals = list<{ requested: number | string; picked: number | string }>(
    await sql.query(
      `SELECT COALESCE(SUM(requested_quantity),0) AS requested, COALESCE(SUM(picked_quantity),0) AS picked
       FROM order_items WHERE order_id = $1 AND tenant_id = $2`,
      [input.orderId, input.tenantId],
    ),
  );
  const requested = Number(totals[0]?.requested ?? 0);
  const picked = Number(totals[0]?.picked ?? 0);
  if (requested < 1 || (picked < requested && !input.allowPartial)) {
    throw AppException.unprocessable('Incomplete order cannot be shipped');
  }
  const pickTotals = list<{ picked_units: number | string; shipped_units: number | string }>(
    await sql.query(
      `SELECT COALESCE(SUM(quantity),0) AS picked_units, COALESCE(SUM(shipped_quantity),0) AS shipped_units
       FROM order_picks WHERE order_id = $1 AND tenant_id = $2`,
      [input.orderId, input.tenantId],
    ),
  );
  const shippedBefore = Number(pickTotals[0]?.shipped_units ?? 0);
  const unshipped = Number(pickTotals[0]?.picked_units ?? 0) - shippedBefore;
  if (unshipped < 1) throw AppException.unprocessable('Nothing to ship');
  const amount = input.quantity ?? unshipped;
  if (!Number.isInteger(amount) || amount < 1 || amount > unshipped) {
    throw AppException.unprocessable(
      'Ship quantity must be a positive integer no greater than the picked quantity not yet shipped',
    );
  }

  const pickRows = list<{
    id: string;
    inventory_item_id: string;
    quantity: number | string;
    shipped_quantity: number | string;
  }>(
    await sql.query(
      `SELECT id, inventory_item_id, quantity, shipped_quantity FROM order_picks
       WHERE order_id = $1 AND tenant_id = $2 AND shipped_quantity < quantity
       ORDER BY created_at, id`,
      [input.orderId, input.tenantId],
    ),
  );
  const allocations: Array<{ pickId: string; inventoryItemId: string; take: number }> = [];
  let left = amount;
  for (const row of pickRows) {
    if (left === 0) break;
    const take = Math.min(Number(row.quantity) - Number(row.shipped_quantity), left);
    allocations.push({ pickId: row.id, inventoryItemId: row.inventory_item_id, take });
    left -= take;
  }
  const perLot = new Map<string, number>();
  for (const allocation of allocations) {
    perLot.set(
      allocation.inventoryItemId,
      (perLot.get(allocation.inventoryItemId) ?? 0) + allocation.take,
    );
  }

  for (const lotId of [...perLot.keys()].sort()) {
    const deduct = perLot.get(lotId) ?? 0;
    const rows = list<{
      id: string;
      quantity: number | string;
      reserved_quantity: number | string;
    }>(
      await sql.query(
        `SELECT id, quantity, reserved_quantity FROM inventory_items
         WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [lotId, input.tenantId],
      ),
    );
    const stock = rows[0];
    if (!stock || Number(stock.quantity) < deduct) {
      throw AppException.unprocessable('Pick quantity exceeds the stock');
    }
    const reservations = list<{ id: string; quantity: number | string }>(
      await sql.query(
        `SELECT id, quantity FROM order_reservations
         WHERE order_id = $1 AND tenant_id = $2 AND inventory_item_id = $3 AND released = false
         ORDER BY id FOR UPDATE`,
        [input.orderId, input.tenantId, stock.id],
      ),
    );
    const ownHeld = reservations.reduce((sum, row) => sum + Number(row.quantity), 0);
    const consume = Math.min(deduct, ownHeld);
    // Shipping must not eat reservations held by other orders.
    if (Number(stock.quantity) - deduct < Number(stock.reserved_quantity) - consume) {
      throw AppException.unprocessable('Pick quantity exceeds the available stock');
    }
    let reservedLeft = consume;
    for (const row of reservations) {
      if (reservedLeft <= 0) break;
      const take = Math.min(Number(row.quantity), reservedLeft);
      reservedLeft -= take;
      await sql.query(
        `UPDATE order_reservations SET quantity = quantity - $1, released = (quantity - $1 = 0)
         WHERE id = $2 AND tenant_id = $3`,
        [take, row.id, input.tenantId],
      );
    }
    const updated = list<{ id: string }>(
      await sql.query(
        `UPDATE inventory_items
         SET quantity = quantity - $1, reserved_quantity = reserved_quantity - $2
         WHERE id = $3 AND tenant_id = $4 AND quantity >= $1 AND reserved_quantity >= $2
         RETURNING id`,
        [deduct, consume, stock.id, input.tenantId],
      ),
    );
    if (!updated.length) throw AppException.conflict('Stock changed since it was read');
    await sql.query(
      `INSERT INTO inventory_movements (
         id, tenant_id, warehouse_id, product_id, inventory_item_id, from_cell_id,
         type, status, quantity, performed_by, completed_at, lot_number, serial_number, expiry_date
       )
       SELECT $1, tenant_id, warehouse_id, product_id, id, cell_id, 'OUTBOUND', 'COMPLETED', $2, $3, now(),
              lot_number, serial_number, expiry_date
       FROM inventory_items WHERE id = $4`,
      [randomUUID(), deduct, input.performedBy, stock.id],
    );
  }
  for (const allocation of allocations) {
    const moved = list<{ id: string }>(
      await sql.query(
        `UPDATE order_picks SET shipped_quantity = shipped_quantity + $1
         WHERE id = $2 AND tenant_id = $3 AND shipped_quantity + $1 <= quantity RETURNING id`,
        [allocation.take, allocation.pickId, input.tenantId],
      ),
    );
    if (!moved.length) throw AppException.conflict('Pick changed since it was read');
  }
  const complete = shippedBefore + amount >= requested;
  await sql.query(
    `INSERT INTO order_shipments (id, tenant_id, order_id, deducted, partial) VALUES ($1,$2,$3,$4,$5)`,
    [input.commandId, input.tenantId, input.orderId, amount, !complete],
  );
  if (!complete) {
    // The exchange feed follows orders.updated_at.
    await sql.query(`UPDATE orders SET updated_at = now() WHERE id = $1 AND tenant_id = $2`, [
      input.orderId,
      input.tenantId,
    ]);
    return { deducted: amount, status: order.status };
  }

  const updated = list<{ id: string }>(
    await sql.query(
      `UPDATE orders SET status = 'SHIPPED', shipped_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = $3 RETURNING id`,
      [input.orderId, input.tenantId, order.status],
    ),
  );
  if (!updated.length) throw AppException.conflict('Order changed since it was read');
  await releaseReservations(sql, input);
  return { deducted: amount, status: 'SHIPPED' };
}
