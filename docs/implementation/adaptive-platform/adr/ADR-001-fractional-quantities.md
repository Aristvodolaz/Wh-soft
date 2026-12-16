# ADR-001: Fractional quantities (inventory and order lines)

- **Status:** PROPOSED (not accepted; no migration written)
- **Date:** 2026-12-16
- **Owner:** Inventory domain (Agent 3)
- **Decision needed from:** project owner, before any schema change

## Context

All quantity columns are INTEGER today:

| Table | Columns |
|---|---|
| `inventory_items` (migration 007) | `quantity`, `reserved_quantity`; `CHECK quantity >= 0`; `CHECK 0 <= reserved_quantity <= quantity` |
| `batches` (008) | `quantity` |
| `inventory_movements` (009) | `quantity` |
| `order_items` (011) | `requested_quantity`, `allocated_quantity`, `picked_quantity` |
| `tasks` (012) | `quantity` |
| `order_reservations` (017) | `quantity` |
| `inbound_receipts` (018) | `expected_quantity` |
| `order_picks`, `order_shipments` (022) | `quantity`, `deducted`, `CHECK quantity > 0` |
| `order_picks` (024, this work) | `shipped_quantity` |

Acceptance example: 10 + 5.5 - 0.75 = 14.75 L must be representable exactly, with no drift.

Code today relies on integers: `Number.isInteger` guards in `fulfill-stock.ts`, `order-commands.ts`, `OrdersService.addItem`, and integer arithmetic in `order-reserve.ts`. Node drivers return PostgreSQL `NUMERIC` as strings, so any change touches every `Number(...)` call site.

## Options

**(a) NUMERIC(18,4) with exact decimal handling.**
- Columns become `NUMERIC(18,4)`. Arithmetic is done in SQL (`quantity - $1`), so the database is the single source of exact arithmetic.
- JS carries values as strings through a decimal type (a small Decimal wrapper, or a decimal library if the owner approves a dependency). Never `parseFloat`.
- Pros: standard SQL, readable data, the 4-decimal scale covers the acceptance example and typical liquid/weight units.
- Cons: every `Number()` call site changes; `Number.isInteger` guards become scale checks; order-reserve logic must use decimal comparison.

**(b) Integer base units (fixed scale 10^-4) with a unit definition table.**
- Store `BIGINT` counts of 0.0001 of the stock unit. 14.75 L is `147500`. A `unit` table holds the display precision per unit (pieces 0, litres 3).
- Pros: JS integer arithmetic is exact below 2^53; existing integer logic, CHECK constraints and guards keep their shape; no string handling.
- Cons: every API boundary converts; reports and external systems must convert; the scale is a global contract that is hard to change later.

**(c) Float (`REAL`/`DOUBLE`/JS `number` as the source of truth).** Rejected. Binary floats cannot represent 0.1 or 0.75 drift-free across repeated subtraction, and a CHECK such as `reserved <= quantity` becomes unreliable at the boundary.

## Recommendation

**Option (a), NUMERIC(18,4), with all stock arithmetic performed in SQL and decimal strings in JS.** Reasons: it keeps arithmetic in one exact place (the database rows that the CHECK constraints protect), it avoids a global integer scale that is expensive to change later, and the migration is a type change plus dual-write rather than a unit conversion of every API.

Rules that go with this option:
1. Maximum 4 decimal places on input. Inputs with more places are rejected (422), never rounded silently.
2. Per-unit precision: a unit definition sets the allowed decimals for display and input (e.g. pieces 0, litres 3). Enforcement happens at the input layer; the column keeps 4.
3. No `REAL` or `DOUBLE PRECISION` anywhere in quantity paths. JS `number` must not be used for stock arithmetic.
4. Comparisons (`available >= requested`) are exact decimal comparisons, in SQL where possible.
5. Pick/reserve semantics do not change: `reserved <= quantity`, `picked <= requested`, reservations are consumed by shipping, and cancel releases only the remaining reservation. Only the number type changes.

## Migration plan (not implemented; each phase is a separate release)

1. **Additive (phase 1).** Add `quantity_dec NUMERIC(18,4)` (and the other quantity columns) next to each integer column, nullable. Add the new CHECKs as `NOT VALID`, then `VALIDATE` after backfill. Forward-only; no column is dropped.
2. **Dual write (phase 2).** Every writer sets both the integer and the decimal column in the same transaction. Integer stays authoritative for reads.
3. **Backfill (phase 3).** Batched per tenant: `UPDATE ... SET quantity_dec = quantity WHERE quantity_dec IS DISTINCT FROM quantity`. Verify with `SELECT count(*) ... WHERE quantity_dec <> quantity` returning 0 before continuing.
4. **Switch reads (phase 4).** Read decimal columns behind a feature flag. Run both paths in staging and compare results for pick, ship, reserve and cancel on the same data.
5. **Switch writes (phase 5).** Decimal becomes authoritative. Integer columns are kept read-only for at least one release window.
6. **Drop (phase 6).** A later migration drops integer columns only after the rollback window closes. Its `down()` does not restore data.

Rollback: at phases 1-4, flip the flag back to integer reads; integer columns are still written. From phase 5, rollback requires the integer columns to still be maintained, which is why phase 5 keeps them for a full window.

Risks to check before phase 1: the `Number.isInteger` guards and `Number(...)` call sites listed above, the integer-only CHECK `quantity > 0` on `order_picks` (becomes `> 0` on NUMERIC), and the composite foreign keys that include quantity-dependent rows (none expected).

## Consequences

- No quantity is ever a float. Acceptance example: 10 + 5.5 - 0.75 stored and summed as `14.7500`.
- Phase 1 needs a migration with a real database to test it; the in-memory tests in `orders/` cannot prove the type change.
- Choosing (b) instead would replace phases 1-3 with a unit conversion of each column. The migration cost is similar; the API cost is higher.
