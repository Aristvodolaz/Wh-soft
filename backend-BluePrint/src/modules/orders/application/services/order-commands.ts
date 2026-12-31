import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { LOCAL_TODAY } from '../../../../shared/database/local-day';
import { completeSupply } from '../../../inventory/application/services/receive-stock';
import { Sql } from '../../../inventory/application/services/stock-move';
import { OrderStatus, STATUS_TRANSITIONS } from '../../domain/entities/order.entity';
import { planLineReserve, ReservePolicy, ShortagePolicy } from './order-reserve';

const ORDER_TYPES = new Set(['INBOUND', 'OUTBOUND', 'TRANSFER', 'RETURN']);

interface OrderRow {
  id: string;
  warehouse_id: string;
  type: string;
  status: string;
}

interface LineRow {
  id: string;
  product_id: string;
  requested_quantity: number | string;
  allocated_quantity: number | string;
  sku: string;
}

interface LotRow {
  id: string;
  product_id: string;
  quantity: number | string;
  reserved_quantity: number | string;
  created_at: Date | string;
  expiry_date: Date | string | null;
  expired: boolean;
}

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function day(value: Date | string | null): string | null {
  if (!value) return null;
  return new Date(value).toISOString().slice(0, 10);
}

export async function applyCreateOrder(
  sql: Sql,
  input: {
    id: string;
    tenantId: string;
    warehouseId: string;
    orderNumber: string;
    type: string;
    createdBy: string | null;
    lines: Array<{
      id: string;
      productId: string;
      requestedQuantity: number;
      notes?: string | null;
    }>;
  },
): Promise<{ id: string; orderNumber: string; type: string }> {
  if (!ORDER_TYPES.has(input.type)) throw AppException.unprocessable('Unknown order type');
  await sql.query(
    `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status, created_by, metadata)
     VALUES ($1,$2,$3,$4,$5,'DRAFT',$6,'{}')`,
    [input.id, input.tenantId, input.warehouseId, input.orderNumber, input.type, input.createdBy],
  );
  for (const line of input.lines) {
    if (!Number.isInteger(line.requestedQuantity) || line.requestedQuantity < 1) {
      throw AppException.unprocessable('Order line quantity must be a positive integer');
    }
    const found = rows<{ id: string; is_active: boolean }>(
      await sql.query(`SELECT id, is_active FROM products WHERE id = $1 AND tenant_id = $2`, [
        line.productId,
        input.tenantId,
      ]),
    );
    if (!found[0] || found[0].is_active === false) {
      throw AppException.unprocessable('Order line product is missing or inactive');
    }
    await sql.query(
      `INSERT INTO order_items (
         id, tenant_id, order_id, product_id, status, requested_quantity, allocated_quantity, picked_quantity, notes
       ) VALUES ($1,$2,$3,$4,'PENDING',$5,0,0,$6)`,
      [
        line.id,
        input.tenantId,
        input.id,
        line.productId,
        line.requestedQuantity,
        line.notes ?? null,
      ],
    );
  }
  return { id: input.id, orderNumber: input.orderNumber, type: input.type };
}

export async function applyReserve(
  sql: Sql,
  input: { tenantId: string; orderId: string; policy: ReservePolicy; shortage: ShortagePolicy },
): Promise<{ reserved: number; short: number }> {
  const orders = rows<OrderRow>(
    await sql.query(
      `SELECT id, warehouse_id, type, status FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  if (order.status !== 'DRAFT')
    throw AppException.unprocessable('Order cannot be reserved in this status');
  const lines = rows<LineRow>(
    await sql.query(
      `SELECT i.id, i.product_id, i.requested_quantity, i.allocated_quantity, p.sku
       FROM order_items i JOIN products p ON p.id = i.product_id
       WHERE i.order_id = $1 AND i.tenant_id = $2 ORDER BY i.id FOR UPDATE OF i`,
      [input.orderId, input.tenantId],
    ),
  );
  if (lines.length === 0) throw AppException.unprocessable('Empty order cannot be confirmed');
  const productIds = [...new Set(lines.map((line) => line.product_id))];
  const lots = rows<LotRow>(
    await sql.query(
      `SELECT id, product_id, quantity, reserved_quantity, created_at, expiry_date,
              COALESCE(expiry_date < ${LOCAL_TODAY}, false) AS expired
       FROM inventory_items
       WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = ANY($3::uuid[])
       ORDER BY id
       FOR UPDATE`,
      [input.tenantId, order.warehouse_id, productIds],
    ),
  );
  const held = new Map(lots.map((lot) => [lot.id, Number(lot.reserved_quantity)]));
  const plans = lines.map((line) => {
    const ofProduct = lots.filter((lot) => lot.product_id === line.product_id);
    // Goods are good through their expiry day. An expired lot stays in stock but goes to no order.
    const expired = ofProduct
      .filter((lot) => lot.expired)
      .reduce((sum, lot) => sum + Number(lot.quantity) - (held.get(lot.id) ?? 0), 0);
    const lineLots = ofProduct
      .filter((lot) => !lot.expired)
      .map((lot) => ({
        id: lot.id,
        quantity: Number(lot.quantity),
        reservedQuantity: held.get(lot.id) ?? 0,
        createdAt: new Date(lot.created_at).toISOString(),
        expiryDate: day(lot.expiry_date),
      }));
    const plan = planLineReserve(
      lineLots,
      Number(line.requested_quantity),
      input.policy,
      'partial',
    );
    if (plan.short > 0 && input.shortage === 'reject') {
      throw AppException.unprocessable(
        expired > 0
          ? `Не хватает ${plan.short} шт. годного товара ${line.sku}: ещё ${expired} шт. с истёкшим сроком годности не резервируются`
          : `Insufficient available quantity of ${line.sku}: requested ${line.requested_quantity}, available ${plan.reserved}`,
      );
    }
    for (const allocation of plan.allocations) {
      held.set(
        allocation.inventoryItemId,
        (held.get(allocation.inventoryItemId) ?? 0) + allocation.quantity,
      );
    }
    return { line, plan };
  });
  let reserved = 0;
  let short = 0;
  for (const { line, plan } of plans) {
    reserved += plan.reserved;
    short += plan.short;
    for (const allocation of plan.allocations) {
      const updated = rows<{ id: string }>(
        await sql.query(
          `UPDATE inventory_items SET reserved_quantity = reserved_quantity + $1
           WHERE id = $2 AND tenant_id = $3 AND quantity - reserved_quantity >= $1
           RETURNING id`,
          [allocation.quantity, allocation.inventoryItemId, input.tenantId],
        ),
      );
      if (!updated.length) throw AppException.unprocessable('Insufficient available quantity');
      await sql.query(
        `INSERT INTO order_reservations (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, released)
         VALUES ($1,$2,$3,$4,$5,$6,false)`,
        [
          randomUUID(),
          input.tenantId,
          input.orderId,
          line.id,
          allocation.inventoryItemId,
          allocation.quantity,
        ],
      );
    }
    await sql.query(
      `UPDATE order_items SET allocated_quantity = allocated_quantity + $1 WHERE id = $2`,
      [plan.reserved, line.id],
    );
  }
  return { reserved, short };
}

export async function applyConfirm(
  sql: Sql,
  input: { tenantId: string; orderId: string; policy: ReservePolicy },
): Promise<void> {
  const orders = rows<OrderRow>(
    await sql.query(
      `SELECT id, type, status FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  if (order.type === 'OUTBOUND' || order.type === 'TRANSFER') {
    await applyReserve(sql, { ...input, shortage: 'reject' });
  } else {
    const lines = rows<{ id: string }>(
      await sql.query(`SELECT id FROM order_items WHERE order_id = $1 AND tenant_id = $2`, [
        input.orderId,
        input.tenantId,
      ]),
    );
    if (lines.length === 0) throw AppException.unprocessable('Empty order cannot be confirmed');
  }
  const updated = rows<{ id: string }>(
    await sql.query(
      `UPDATE orders SET status = 'CONFIRMED', confirmed_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = 'DRAFT' RETURNING id`,
      [input.orderId, input.tenantId],
    ),
  );
  if (!updated.length) throw AppException.conflict('Order changed since it was read');
}

export async function applyCancel(
  sql: Sql,
  input: { tenantId: string; orderId: string },
): Promise<void> {
  const orders = rows<{ id: string; status: string }>(
    await sql.query(
      `SELECT id, status FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  if (order.status === OrderStatus.CANCELLED)
    throw AppException.unprocessable('Reserve was already released');
  const allowed = STATUS_TRANSITIONS[order.status as OrderStatus] ?? [];
  if (!allowed.includes(OrderStatus.CANCELLED)) {
    throw AppException.unprocessable(
      `Cannot transition order from "${order.status}" to "CANCELLED"`,
    );
  }
  const { accepted, shipped } = await movedUnits(sql, input);
  if (accepted > 0) {
    throw AppException.unprocessable(
      `По поставке уже принято ${accepted} шт., отменить её нельзя. Закройте остаток поставки`,
    );
  }
  if (shipped > 0) {
    throw AppException.unprocessable(
      `По заказу уже отгружено ${shipped} шт., отменить его нельзя. Закройте остаток заказа`,
    );
  }
  await releaseReservations(sql, input);
  const cancelled = rows<{ id: string }>(
    await sql.query(
      `UPDATE orders SET status = 'CANCELLED', cancelled_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = $3 RETURNING id`,
      [input.orderId, input.tenantId, order.status],
    ),
  );
  if (!cancelled.length) throw AppException.conflict('Order changed since it was read');
}

/** Units that already came in or left by this order: such an order is closed, not cancelled. */
async function movedUnits(
  sql: Sql,
  input: { tenantId: string; orderId: string },
): Promise<{ accepted: number; shipped: number }> {
  const [moved] = rows<{ accepted: number | string; shipped: number | string }>(
    await sql.query(
      `SELECT (SELECT COALESCE(SUM(accepted), 0) FROM inbound_receipts WHERE order_id = $1 AND tenant_id = $2) AS accepted,
              (SELECT COALESCE(SUM(shipped_quantity), 0) FROM order_picks WHERE order_id = $1 AND tenant_id = $2) AS shipped`,
      [input.orderId, input.tenantId],
    ),
  );
  return { accepted: Number(moved?.accepted ?? 0), shipped: Number(moved?.shipped ?? 0) };
}

/**
 * Nothing more will come or leave: a partly received supply is completed with its shortage on record, a partly
 * shipped order becomes SHIPPED at the time of its last shipment and gives back what it still holds.
 */
export async function applyCloseRemainder(
  sql: Sql,
  input: { tenantId: string; orderId: string; performedBy: string },
): Promise<OrderStatus> {
  const [order] = rows<{ type: string; status: OrderStatus }>(
    await sql.query(
      `SELECT type, status FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  if (!order) throw AppException.notFound('Order', input.orderId);
  // Only an order in work, as for the cancellation.
  if (!(STATUS_TRANSITIONS[order.status] ?? []).includes(OrderStatus.CANCELLED)) {
    throw AppException.unprocessable('В текущем статусе закрыть остаток нельзя');
  }
  const { accepted, shipped } = await movedUnits(sql, input);
  if (order.type === 'INBOUND') {
    if (accepted === 0) {
      throw AppException.unprocessable('По поставке ещё ничего не принято: её можно отменить');
    }
    await sql.query(
      `INSERT INTO inbound_receipts (id, tenant_id, order_id, order_item_id, expected_quantity, accepted, discrepancy,
                                     closes_line, performed_by)
       SELECT gen_random_uuid(), oi.tenant_id, oi.order_id, oi.id, oi.requested_quantity, 0,
              oi.requested_quantity - COALESCE(r.received, 0), true, $3
       FROM order_items oi
       LEFT JOIN LATERAL (
         SELECT SUM(accepted)::int AS received, bool_or(closes_line) AS closed
         FROM inbound_receipts WHERE order_item_id = oi.id AND tenant_id = oi.tenant_id
       ) r ON true
       WHERE oi.order_id = $1 AND oi.tenant_id = $2
         AND oi.requested_quantity > COALESCE(r.received, 0) AND NOT COALESCE(r.closed, false)`,
      [input.orderId, input.tenantId, input.performedBy],
    );
    if (!(await completeSupply(sql, input)))
      throw AppException.conflict('Order changed since it was read');
    return OrderStatus.DELIVERED;
  }
  if (shipped === 0) {
    throw AppException.unprocessable('По заказу ещё ничего не отгружено: его можно отменить');
  }
  await releaseReservations(sql, input);
  await sql.query(
    `UPDATE orders SET status = 'SHIPPED', shipped_at = COALESCE(
       (SELECT MAX(created_at) FROM order_shipments WHERE order_id = $1 AND tenant_id = $2), now())
     WHERE id = $1 AND tenant_id = $2`,
    [input.orderId, input.tenantId],
  );
  return OrderStatus.SHIPPED;
}

/** Gives back everything the order still holds. Caller holds the order row lock. */
export async function releaseReservations(
  sql: Sql,
  input: { tenantId: string; orderId: string },
): Promise<void> {
  const reservations = rows<{ id: string; inventory_item_id: string; quantity: number | string }>(
    await sql.query(
      `SELECT id, inventory_item_id, quantity FROM order_reservations
       WHERE order_id = $1 AND tenant_id = $2 AND released = false
       ORDER BY inventory_item_id, id FOR UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  for (const reservation of reservations) {
    const updated = rows<{ id: string }>(
      await sql.query(
        `UPDATE inventory_items SET reserved_quantity = reserved_quantity - $1
         WHERE id = $2 AND tenant_id = $3 AND reserved_quantity >= $1 RETURNING id`,
        [Number(reservation.quantity), reservation.inventory_item_id, input.tenantId],
      ),
    );
    if (!updated.length) throw AppException.unprocessable('Reserve was already released');
    await sql.query(
      `UPDATE order_reservations SET released = true WHERE id = $1 AND released = false`,
      [reservation.id],
    );
  }
}
