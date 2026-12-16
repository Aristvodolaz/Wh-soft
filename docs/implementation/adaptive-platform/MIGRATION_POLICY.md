# Migration policy (orders and fulfilment)

Applies to `backend-BluePrint/src/infrastructure/database/migrations/`.

## Rules
1. Forward-only. Every migration has an empty `down()` that says why. Never edit a migration that has run in any environment (001 to 025 are frozen). Fix forward with a new, additive migration.
2. Additive first: new nullable columns or columns with a safe default, new tables, new constraints that existing rows already satisfy. Verify before adding a CHECK or FK.
3. Guards must be scoped to the table (`conrelid = 'table'::regclass`), never matched by constraint name alone. A name-only guard can skip the constraint silently.
4. Backfills must derive values from actual rows and state the derivation in the migration comment. Do not assume a constant. If the data cannot be derived, refuse (throw) and name the rows. Never change stock or shipments in a migration.
5. Fail closed: any condition the migration cannot repair throws with the affected ids. A migration that repairs data must check its result and throw if the invariant still does not hold.
6. Each migration runs inside the runner transaction (TypeORM default `transaction: 'all'`).

## Deployment
- Stop or drain writers of the affected tables before running migrations that rewrite rows (024, 025). Old application code that ships without `shipped_quantity` would re-deduct stock after a backfill.
- Run the migration on a copy first. Record migration count, exit code and per-table row counts plus checksums before and after.

## Verification required for a migration in this area
1. Fresh empty `_test` database: full run, exit code, migration count.
2. Upgrade from the previous schema: restore that schema by replaying the migrations up to it (not by hand-editing the history), seed legacy-shaped rows, run the new migrations, compare row counts and checksums of the source tables, and check every derived value against its derivation.
3. Integration tests against the migrated schema (not hand-made tables), gated by `RUN_STOCK_PG=1` and a database name ending in `_test`.

## Test databases
- Use only the isolated PostgreSQL test instance. Database names must end in `_test`.
- `DB_NAME` must be set explicitly. Never let the data source read a developer `.env` that points to a shared host.

## Status of this change
- 024: reviewed; the backfill matches the derivation for all legacy rows (legacy ship deducted the whole pick set and set SHIPPED). No change to 024.
- 025: added. Scoped guards on `order_picks`, plus a fail-closed reconciliation of `shipped_quantity` against `order_shipments`.
- 026: another session's migration (`OrganizationProfileColumns`). Not reviewed here.
