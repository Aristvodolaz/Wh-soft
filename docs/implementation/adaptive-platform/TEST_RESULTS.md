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
| Android Gradle tests and build | not run | android-BluePrint | - | BLOCKED | No Java runtime (B-02). |
| Migration chain on PostgreSQL | not run | - | - | BLOCKED | No isolated database (B-01). |
| Backend e2e and PG specs | not run | backend-BluePrint | - | BLOCKED | No isolated database (B-01). |
