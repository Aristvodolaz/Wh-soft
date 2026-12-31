# Implementation progress (adaptive platform mission)

Status date: 2026-12-16. Branch `main`, base HEAD `0505379f`. Nothing committed; the working tree already had ~240 user changes, which were not touched.

## Task status

| Task | Title | Status | Evidence |
|---|---|---|---|
| P0-01 | Close SHIPPED bypass in generic status transition | IMPLEMENTED | `orders.service.ts` `transitionStatus` rejects SHIPPED (422). Unit test updated: `orders.service.spec.ts`. |
| P0-02 | Add missing tables (order_picks, order_shipments, task_events, task_effects, slotting_applications) | IMPLEMENTED, NOT VERIFIED ON POSTGRES | Migration `1710000000022-CreateFulfillmentAndTaskEventTables.ts`. Compiles under `tsc`; not executed against a database. |
| P0-03 | Backend type check and unit tests | VERIFIED | `npx tsc --noEmit` exit 0; `npx jest` 32 suites passed, 9 skipped; 205 passed, 23 skipped. |

## Not done in this wave (open)

- PICKED transition still has no check. Stock moves only at shipment, which reads `order_picks`, so a status-only PICKED does not change stock. A business rule (require full pick) needs confirmation.
- Migration 022 is untested against PostgreSQL (no database available here). Required: empty-DB migration run, upgrade run, PG integration specs with `RUN_STOCK_PG`.
- `down()` of migration 022 is a no-op by design.
- Inventory quantities are `INTEGER`. Fractional units (AT-02, AT-04) need a decimal migration. Not started.
- Permissions (WORKER can call `move` with OUTBOUND), tenant negative E2E tests, auth/refresh review, backup/restore, import/export, trial lifecycle, capability model, MICRO UX, Android, landing: not started.
- Web Jest configuration fails to start (TS2345 in `jest.config.ts`). Not fixed in this wave.

## Release readiness

Not evaluated as READY at any level. Verified: backend unit tests and type check only.
