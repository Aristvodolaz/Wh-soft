# Test results

Status date: 2026-12-16. Only results actually executed are listed.

| Check | Command | Working directory | Exit | Result | Limits |
|---|---|---|---|---|---|
| Backend type check | `npx tsc --noEmit --incremental false` | backend-BluePrint | 0 | pass | Run after migration 022 rewrite. |
| Backend unit tests (full) | `npx jest --runInBand` | backend-BluePrint | 0 | 32 suites passed, 9 skipped; 205 tests passed, 23 skipped | Run before the 022 rewrite (migrations are not unit-tested). PostgreSQL specs skipped (no database). |
| Orders unit tests | `npx jest src/modules/orders --runInBand` | backend-BluePrint | 0 | 2 suites passed, 2 skipped; 20 tests passed, 5 skipped | PG specs skipped. |
| Web type check | `npx tsc --noEmit` | web-BluePrint | 0 | pass | Type check only. |
| Landing type check | `npx tsc --noEmit` | landing-BluePrint | 0 | pass | Type check only. |
| Web Jest | not run | web-BluePrint | - | NOT_RUN | Known configuration failure (B-06). |
| Web lint and production build | not run | web-BluePrint | - | NOT_RUN | Not attempted in this wave. |
| Android unit tests (before B-07 fix) | `gradlew.bat testDebugUnitTest` (JAVA_HOME = Corretto 17.0.16) | android-BluePrint | 0 | BUILD SUCCESSFUL; 43 tests, 0 failures | Baseline. |
| Android unit tests, debug and release assembles | `gradlew.bat testDebugUnitTest assembleDebug assembleRelease` | android-BluePrint | 0 | BUILD SUCCESSFUL; 44 tests, 0 failures, 0 skipped; app-debug.apk and app-release-unsigned.apk produced | Release APK is unsigned. Device or emulator run not performed. |
| Android manifest check | merged manifests in app/build | android-BluePrint | - | release: no usesCleartextTraffic, networkSecurityConfig set; debug: networkSecurityConfig set | Read from build output. |
| Migration chain on PostgreSQL | see section below | backend-BluePrint | 0 | Verified on isolated PostgreSQL 16.14 | |
| Backend e2e and PG specs (RUN_STOCK_PG) | not run | backend-BluePrint | - | NOT_RUN | Migrated database now available; not yet executed. |

## 2026-12-16 — isolated PostgreSQL 16 verification

Environment: PostgreSQL 16.14 (embedded Windows binaries from the npm package
@embedded-postgres/windows-x64@16.14.0-beta.17, stored outside the repository), loopback
127.0.0.1:15432, dedicated data directory and role. Port 5432 was not used. Test credentials are
in a gitignored local file and are not recorded here.

| Check | Command | Exit | Result | Limits |
|---|---|---|---|---|
| Empty DB, full chain | `npm run migration:run:test` (DB inventum_migration_test) | 0 | Applied 22 migrations (001–022) | Before 023 existed. |
| Re-run | same | 0 | Applied 0 | Idempotent. |
| Add 023 | `npm run migration:run:test` | 0 | Applied 1 (023) | |
| Schema verification | `pg` query on information_schema / pg_constraint | 0 | Five tables present; composite tenant FKs; check constraints; unique (tenant_id,id) indexes on order_items and tasks; quantity is integer like inventory_items | Read-only query. |
| Empty DB, full chain (upgrade DB) | `npm run migration:run` (DB inventum_upgrade_test) | 0 | 23 migrations recorded | |
| Upgrade from 021 state | simulated: drop 022/023 objects and records, keep probe row, run migrations | 0 | 022 and 023 applied; probe row preserved; re-run: "No migrations are pending" | Simulation of the 021 state, not a real prior release. |
| Migration contract tests | `RUN_MIGRATION_PG=1 npx jest src/infrastructure/database/migration-contract.pg.spec.ts` | 0 | 8 passed, 0 failed, 0 skipped | Covers valid partial pick, cross-order pick rejection, cross-tenant pick, quantity>0, duplicate command id, cross-tenant task_events/task_effects/slotting. |
| Same spec without flag | `npx jest …migration-contract…` | 0 | 8 skipped | Expected without a database. |
| Backend type check | `npx tsc --noEmit --incremental false` | 0 | pass | |
| Backend unit tests | `npx jest --runInBand` | 0 | 32 suites passed, 10 skipped; 205 passed, 31 skipped | PG specs still skipped (RUN_STOCK_PG not set). |

Not yet run against PostgreSQL: existing `*.pg.spec.ts` suites (RUN_STOCK_PG), API e2e specs,
concurrency tests, backup and restore. Migration 022's column-compatibility guard for a pre-existing
incompatible table is implemented but not yet tested with a conflicting table.
