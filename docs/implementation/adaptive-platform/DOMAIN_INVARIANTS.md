# Domain invariants: orders and fulfilment

Scope: `backend-BluePrint/src/modules/orders/**`. Inventory stock rules are owned by `inventory/` and are referenced here only where orders depend on them.

## Approved business decision (2026-12-16)

- PICKED means the full required scope of an order line was picked. Partial picks are allowed.
- Order status PICKED is set only when every line has `picked_quantity = requested_quantity`.
- Shipping performs the stock reduction.
- A partial shipment does not mark the order SHIPPED. SHIPPED is set when all requested quantity is picked and shipped, or when a manager closes the remainder (2026-12-31).
- Cancellation releases only the remaining (unshipped) reservations.
- Every command is idempotent by its command id. A repeated id has no further effect.

## Status transitions

- Allowed transitions are defined only in `STATUS_TRANSITIONS` (`domain/entities/order.entity.ts`). Terminal statuses have no outgoing transitions.
- The generic `transitionStatus` path refuses:
  - `SHIPPED`: requires the shipment command (it reduces stock).
  - `PICKED`: set only by the pick command when all lines are full.
  - `CONFIRMED` and `CANCELLED` go through `applyConfirm` and `applyCancel`, which carry the stock effects.
- Any status change with a stock effect runs inside a command, under the order row lock.

## Lock order

`orders` row (FOR UPDATE) first, then `order_items`, then `inventory_items` in ascending id, then `order_reservations` per lot. Every command that touches stock locks the order row first, so two commands on one order serialise and no two commands take these locks in reverse order.

## Pick (`applyPick`)

1. Lock the order. If the command id already exists for this order, return a no-op (`quantity: 0`). If it exists for another order, reject with 409.
2. Quantity must be a positive integer. The order must be IN_PICKING.
3. The scan must match one order line. `picked + quantity <= requested`, and `picked + quantity <= allocated_quantity` (a pick cannot exceed the reservation; refused with a domain error, not the DB CHECK).
4. Stock must match the lot and cell filters and hold at least `quantity`.
5. Insert one `order_picks` row (id = command id). Increase `picked_quantity` (guarded in SQL to stay <= requested). Line status becomes PICKED when the line is full.
6. If every line is full, the order moves IN_PICKING to PICKED. Otherwise it stays IN_PICKING.

## Ship (`applyShip`)

1. Lock the order. If the command id already exists for this order, return a no-op. If it exists for another order, reject with 409.
2. The order must be IN_PICKING, PICKED or PACKED. SHIPPED is rejected.
3. Without `allowPartial`, all lines must be fully picked.
4. `quantity` (optional, positive integer) is the units this command ships. Omitted means every picked unit not yet shipped. The amount must not exceed the unshipped picked quantity of the order. Units are allocated to picks in `(created_at, id)` order, so the shipped total is always a prefix of the picks. If nothing is unshipped, reject.
5. Per lot: `inventory_items.quantity` drops by the shipped amount, and `reserved_quantity` drops by the part held by **this order's** reservations, up to the amount shipped. Shipping must not consume reservations held by other orders; if it would, the command is rejected.
6. Each consumed reservation row loses that quantity; a row that reaches 0 is marked released.
7. One `inventory_movements` OUTBOUND row per lot. Each allocated pick gets `shipped_quantity` increased by the units allocated to it (guarded: never above `quantity`).
8. One `order_shipments` row (id = command id, `partial` = not complete).
9. The order becomes SHIPPED only when shipped units reach the requested quantity. A partial ship leaves the status unchanged (IN_PICKING or PICKED).

## Cancel (`applyCancel`)

- Allowed only from statuses whose `STATUS_TRANSITIONS` include CANCELLED. SHIPPED and terminal statuses are refused.
- Refused once any unit was received or shipped by the order: the remainder is closed instead (2026-12-31).
- Releases the remaining quantity of every unreleased `order_reservations` row: `reserved_quantity` drops by that amount and the row is marked released. Shipped units are already out of `reserved_quantity` and are not released again.
- A second cancel is refused ("Reserve was already released").

## Close the remainder (`applyCloseRemainder`, 2026-12-31)

- For an order that could be cancelled by its status, but already received or shipped something.
- Supply: every open line gets a closing receipt with its shortage; the supply becomes DELIVERED («Завершён»). A supply also gets there by itself when its last line is received or closed (`completeSupply`).
- Other orders: the remaining reservations are released, the order becomes SHIPPED at the time of its last shipment.
- Open RECEIVE, PICK, PACK and SHIP tasks of the order are cancelled; PUT_AWAY stays.

## Stock invariants (checked by the database)

- `inventory_items.quantity >= 0`
- `0 <= reserved_quantity <= quantity`
- `order_picks.quantity > 0`
- `order_picks.shipped_quantity` between 0 and `quantity` (migration 024)
- `order_items.picked_quantity <= requested_quantity` and `<= allocated_quantity` (enforced in the pick command; DB CHECK on allocated)
- Per order: `SUM(order_picks.shipped_quantity) = SUM(order_shipments.deducted)` (checked and repaired by migration 025 for legacy data)

## Known limits

- Quantities are integers. Fractional quantities are a proposal only: see `adr/ADR-001-fractional-quantities.md` (PROPOSED).
- Idempotency for a repeated command with a different body: the first body wins; the repeat is a no-op and its body is not compared.
- Reservation reassignment between orders is not implemented (approved decision 1 allows it as a later explicit command). A pick is not bound to a reservation lot: the allocation check is per line, and the ship-time check protects other orders' reservations on the lot.
- Shipped quantity is derived per line from `order_picks.shipped_quantity`; `order_items` has no shipped column.
- Legacy shipments (before migration 024) did not release `order_reservations` rows of the shipped orders. Those rows remain unreleased, so `inventory_items.reserved_quantity` may include them. Reconciling them needs a business decision and is not done by migration.
- The DB-backed tests are in `fulfillment.migrated.pg.spec.ts` (migrated schema, gated by `RUN_STOCK_PG=1` and a `_test` database). `fulfill-stock.pg.spec.ts` uses a temporary schema.
