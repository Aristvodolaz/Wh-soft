# Architecture target: adaptive platform (organisation foundations)

Scope of this document: the `organization` module only. Inventory, orders and auth are not changed.

## Shape

- One inventory engine. Operational profiles (MICRO, BUSINESS, WMS) are presets over it.
- `organization` module (`backend-BluePrint/src/modules/organization/`):
  - `domain/`: pure functions and types (capability model, trial calendar, subscription state machine,
    capability view, system storage codes). No I/O. Covered by unit tests.
  - `application/`: `OrganizationService` (reads profile, capability check, MICRO provisioning) and
    `DefaultStorageService` (idempotent default storage, behind a store port).
  - `infrastructure/`: TypeORM store for default storage, plus a gated PostgreSQL spec.
  - `interface/`: `GET /organization/capabilities`.
- `OrganizationProfile` is a read model over the existing `tenants` table. The `Tenant` entity in
  `auth/` is not modified.

## Data

- `tenants` gains profile columns in migration 026 (additive, forward-only). See
  `MIGRATION_POLICY` (pending, owned by another agent) for the migration rules this follows.
- Default storage uses the existing `warehouses`, `zones` and `cells` tables. No new tables.
  Stable code `SYS-DEFAULT`. Unique keys: `(tenant_id, code)`, `(warehouse_id, code)`, `(zone_id, code)`.
- `warehouse_id` on zones and cells stays NOT NULL. Default storage gives every MICRO organisation a
  real warehouse row, so no nullable warehouse is introduced.

## Rules

- Entitlements and status are enforced on the server. The client is never trusted.
- Tenant comes from the token, never from a request parameter.
- Expired trial means READ_ONLY. Data is never deleted. Export stays available.

## Not built here

- UI for profiles or capabilities.
- Payment, pricing, automatic charges, notifications.
- Deletion guard wiring in warehouse, zone and cell modules (helper `assertDeletable` exists).
- A database trigger that blocks deleting `SYS-DEFAULT` rows.
- Global auth guard (owned by another agent). This module uses the existing `AuthGuard('jwt')` pattern.
