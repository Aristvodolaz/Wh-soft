import { Sql } from '../../../inventory/application/services/stock-move';

/**
 * Stale reservation reconciliation. Legacy shipments did not release the order's reservation,
 * so unreleased rows can outlive the order. Order status alone is not evidence: a row is only
 * SAFE_TO_RECONCILE when picks and shipments prove the expected residual is zero.
 * Stock is never changed: only reservation rows and the lot's reserved_quantity are reduced.
 */

export type ReconciliationClass =
  | 'CONSISTENT'
  | 'SAFE_TO_RECONCILE'
  | 'AMBIGUOUS'
  | 'INVALID_RELATIONSHIP'
  | 'MANUAL_REVIEW_REQUIRED';

export interface ReservationCandidate {
  reservationId: string;
  orderId: string;
  orderItemId: string;
  lotId: string;
  reservedQty: number;
  orderStatus: string;
  itemFound: boolean;
  requested: number;
  pickedItem: number;
  shippedItem: number;
  itemUnreleased: number;
  shipments: number;
  orderFullyShipped: boolean;
  lotQuantity: number;
  lotReserved: number;
  lotUnreleased: number;
}

export interface Classified {
  classification: ReconciliationClass;
  expectedReleaseQty: number;
  reason: string;
  violatedInvariants: string[];
}

const ACTIVE = new Set(['DRAFT', 'CONFIRMED', 'IN_PICKING', 'PICKED', 'IN_PACKING', 'PACKED']);
const COMPLETE = new Set(['SHIPPED', 'DELIVERED']);

/** Pure decision. Every SAFE result is derivable from the candidate row alone. */
export function classifyReservation(c: ReservationCandidate): Classified {
  const none = (
    classification: ReconciliationClass,
    reason: string,
    violated: string[] = [],
  ): Classified => ({
    classification,
    expectedReleaseQty: 0,
    reason,
    violatedInvariants: violated,
  });
  const lotViolation =
    c.lotReserved !== c.lotUnreleased
      ? ['lot.reserved_quantity differs from unreleased reservations']
      : [];

  if (!c.itemFound)
    return none('INVALID_RELATIONSHIP', 'reservation line is not on its order', [
      'reservation belongs to a foreign order line',
    ]);
  if (c.orderStatus === 'CANCELLED') {
    if (c.pickedItem === 0 && c.shippedItem === 0) {
      return {
        classification: 'SAFE_TO_RECONCILE',
        expectedReleaseQty: c.reservedQty,
        reason: 'cancelled order with no picks or shipments on this line',
        violatedInvariants: ['stale reservation on cancelled order'],
      };
    }
    return none(
      'MANUAL_REVIEW_REQUIRED',
      'cancelled order has picks or shipments on this line',
      lotViolation,
    );
  }
  if (COMPLETE.has(c.orderStatus)) {
    if (c.shipments > 0 && c.orderFullyShipped) {
      return {
        classification: 'SAFE_TO_RECONCILE',
        expectedReleaseQty: c.reservedQty,
        reason: 'every line shipped in full; residual reservation has no remaining need',
        violatedInvariants: ['stale reservation on completed order'],
      };
    }
    return none(
      'MANUAL_REVIEW_REQUIRED',
      'order status is complete but shipment records do not prove full shipment',
      ['status without reliable shipment records', ...lotViolation],
    );
  }
  if (ACTIVE.has(c.orderStatus)) {
    if (c.itemUnreleased > c.requested - c.shippedItem) {
      return none(
        'AMBIGUOUS',
        'unreleased reservations exceed the remaining need of this line',
        lotViolation,
      );
    }
    return none('CONSISTENT', 'reservations do not exceed the remaining need', lotViolation);
  }
  return none('MANUAL_REVIEW_REQUIRED', `unknown order status ${c.orderStatus}`, lotViolation);
}

export const CANDIDATES_SQL = `
SELECT r.id AS reservation_id, r.order_id, r.order_item_id, r.inventory_item_id AS lot_id,
  r.quantity::int AS reserved_qty, o.status AS order_status,
  (oi.id IS NOT NULL) AS item_found,
  COALESCE(oi.requested_quantity, 0)::int AS requested,
  (SELECT COALESCE(SUM(p.quantity), 0)::int FROM order_picks p
    WHERE p.tenant_id = r.tenant_id AND p.order_item_id = r.order_item_id) AS picked_item,
  (SELECT COALESCE(SUM(p.shipped_quantity), 0)::int FROM order_picks p
    WHERE p.tenant_id = r.tenant_id AND p.order_item_id = r.order_item_id) AS shipped_item,
  (SELECT COALESCE(SUM(x.quantity), 0)::int FROM order_reservations x
    WHERE x.tenant_id = r.tenant_id AND x.order_item_id = r.order_item_id AND x.released = false) AS item_unreleased,
  (SELECT COUNT(*)::int FROM order_shipments s WHERE s.tenant_id = r.tenant_id AND s.order_id = r.order_id) AS shipments,
  NOT EXISTS (
    SELECT 1 FROM order_items x
    WHERE x.tenant_id = o.tenant_id AND x.order_id = o.id
      AND x.requested_quantity > COALESCE((SELECT SUM(p.shipped_quantity) FROM order_picks p WHERE p.order_item_id = x.id), 0)
  ) AS order_fully_shipped,
  lot.quantity::int AS lot_quantity, lot.reserved_quantity::int AS lot_reserved,
  (SELECT COALESCE(SUM(x.quantity), 0)::int FROM order_reservations x
    WHERE x.inventory_item_id = lot.id AND x.released = false) AS lot_unreleased
FROM order_reservations r
JOIN orders o ON o.id = r.order_id AND o.tenant_id = r.tenant_id
JOIN inventory_items lot ON lot.id = r.inventory_item_id AND lot.tenant_id = r.tenant_id
LEFT JOIN order_items oi ON oi.id = r.order_item_id AND oi.order_id = r.order_id AND oi.tenant_id = r.tenant_id
WHERE r.tenant_id = $1 AND r.released = false
  AND ($2::uuid[] IS NULL OR r.id = ANY($2::uuid[]))
ORDER BY r.id`;

interface Row {
  reservation_id: string;
  order_id: string;
  order_item_id: string;
  lot_id: string;
  reserved_qty: number;
  order_status: string;
  item_found: boolean;
  requested: number;
  picked_item: number;
  shipped_item: number;
  item_unreleased: number;
  shipments: number;
  order_fully_shipped: boolean;
  lot_quantity: number;
  lot_reserved: number;
  lot_unreleased: number;
}

export async function loadCandidates(
  sql: Sql,
  tenantId: string,
  ids?: string[],
): Promise<ReservationCandidate[]> {
  const rows = (await sql.query(CANDIDATES_SQL, [tenantId, ids ?? null])) as Row[];
  return rows.map((r) => ({
    reservationId: r.reservation_id,
    orderId: r.order_id,
    orderItemId: r.order_item_id,
    lotId: r.lot_id,
    reservedQty: Number(r.reserved_qty),
    orderStatus: r.order_status,
    itemFound: Boolean(r.item_found),
    requested: Number(r.requested),
    pickedItem: Number(r.picked_item),
    shippedItem: Number(r.shipped_item),
    itemUnreleased: Number(r.item_unreleased),
    shipments: Number(r.shipments),
    orderFullyShipped: Boolean(r.order_fully_shipped),
    lotQuantity: Number(r.lot_quantity),
    lotReserved: Number(r.lot_reserved),
    lotUnreleased: Number(r.lot_unreleased),
  }));
}

export interface PlanItem extends Classified {
  reservationId: string;
  orderId: string;
  lotId: string;
  reservedQty: number;
  orderStatus: string;
  lotAvailableBefore: number;
  lotAvailableAfter: number;
}

export interface Plan {
  tenantId: string;
  examined: number;
  counts: Record<ReconciliationClass, number>;
  items: PlanItem[];
}

/** Read-only. Produces the dry-run report. */
export async function planReconciliation(
  sql: Sql,
  tenantId: string,
  ids?: string[],
): Promise<Plan> {
  const candidates = await loadCandidates(sql, tenantId, ids);
  const counts: Record<ReconciliationClass, number> = {
    CONSISTENT: 0,
    SAFE_TO_RECONCILE: 0,
    AMBIGUOUS: 0,
    INVALID_RELATIONSHIP: 0,
    MANUAL_REVIEW_REQUIRED: 0,
  };
  const items: PlanItem[] = [];
  for (const c of candidates) {
    const k = classifyReservation(c);
    counts[k.classification] += 1;
    if (k.classification !== 'SAFE_TO_RECONCILE') continue;
    const available = c.lotQuantity - c.lotReserved;
    items.push({
      ...k,
      reservationId: c.reservationId,
      orderId: c.orderId,
      lotId: c.lotId,
      reservedQty: c.reservedQty,
      orderStatus: c.orderStatus,
      lotAvailableBefore: available,
      lotAvailableAfter: available + k.expectedReleaseQty,
    });
  }
  return { tenantId, examined: candidates.length, counts, items };
}

export interface ApplyResult {
  reservationId: string;
  outcome: 'RELEASED' | 'SKIPPED_CHANGED';
  released: number;
  lotReservedBefore: number;
  lotReservedAfter: number;
}

/**
 * Apply one planned release. Caller opens the transaction. Locks follow the ship order:
 * order, lot, reservation. The row is re-classified under those locks; any change skips it.
 */
export async function applyPlannedRelease(
  sql: Sql,
  tenantId: string,
  planned: PlanItem,
): Promise<ApplyResult> {
  const skip = (lotReserved: number): ApplyResult => ({
    reservationId: planned.reservationId,
    outcome: 'SKIPPED_CHANGED',
    released: 0,
    lotReservedBefore: lotReserved,
    lotReservedAfter: lotReserved,
  });
  const current = await loadCandidates(sql, tenantId, [planned.reservationId]);
  const lotId = current[0]?.lotId ?? planned.lotId;
  await sql.query('SELECT id FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE', [
    planned.orderId,
    tenantId,
  ]);
  await sql.query('SELECT id FROM inventory_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [
    lotId,
    tenantId,
  ]);
  await sql.query('SELECT id FROM order_reservations WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [
    planned.reservationId,
    tenantId,
  ]);
  const fresh = await loadCandidates(sql, tenantId, [planned.reservationId]);
  const row = fresh[0];
  if (!row) return skip(0);
  const k = classifyReservation(row);
  if (
    k.classification !== 'SAFE_TO_RECONCILE' ||
    k.expectedReleaseQty !== planned.expectedReleaseQty ||
    row.reservedQty !== planned.reservedQty
  ) {
    return skip(row.lotReserved);
  }
  const released = await sql.query(
    `UPDATE order_reservations SET quantity = 0, released = true
     WHERE id = $1 AND tenant_id = $2 AND released = false AND quantity = $3 RETURNING id`,
    [planned.reservationId, tenantId, row.reservedQty],
  );
  if (!released.length) return skip(row.lotReserved);
  const lot = await sql.query(
    `UPDATE inventory_items SET reserved_quantity = reserved_quantity - $1
     WHERE id = $2 AND tenant_id = $3 AND reserved_quantity >= $1 RETURNING reserved_quantity`,
    [row.reservedQty, row.lotId, tenantId],
  );
  if (!lot.length)
    throw new Error(
      'Lot reserved_quantity is below the released reservation; transaction must roll back.',
    );
  return {
    reservationId: planned.reservationId,
    outcome: 'RELEASED',
    released: row.reservedQty,
    lotReservedBefore: row.lotReserved,
    lotReservedAfter: row.lotReserved - row.reservedQty,
  };
}
