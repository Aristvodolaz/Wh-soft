# Local development environment

Scope: this machine only. Nothing here connects to production or shared infrastructure.

## Services and ports
| Service | Endpoint | Version | Owner |
|---|---|---|---|
| PostgreSQL | 127.0.0.1:15432 | 16.14 (embedded binaries) | project cluster, started by `dev.ps1 start` |
| Redis | 127.0.0.1:6399 (password required) | 7.4.12 (source build in WSL) | project build, started by `dev.ps1 start` |
| Backend (NestJS) | http://127.0.0.1:3030/api | - | `dev.ps1 start` |
| Web (Next.js) | http://localhost:3000 | - | `dev.ps1 start` |
| Landing (Next.js) | http://localhost:3001 | - | `dev.ps1 start` |
| Storybook | 6006 | - | not installed (DS-P1-06) |

Not used: PostgreSQL 17 on 5432 (unrelated), any remote host in `backend-BluePrint/.env`.

## Databases and roles
- Role `inventum_app`: non-superuser, owns the three local databases. Its password is in the gitignored files below.
- `inventum_dev`: interactive development. Migrated to the latest migration (026).
- `inventum_test`: integration tests. Not used for visual checks.
- `inventum_demo`: demonstration data, migrated and seeded (see DEMO_DATA.md).
- Each database carries a comment marker (`inventum-local:<env>`). Commands check it before writing.
- Older databases from earlier verification (`inventum_migration_test`, `inventum_upgrade_test`, etc.) are left untouched.

## Configuration files (gitignored)
- `backend-BluePrint/.env.development.local`, `.env.test.local`, `.env.demo.local`. Created by `setup-local-db.cjs`. Contents are secrets; never copy them into docs.
- Sanitised examples: `backend-BluePrint/.env.local.example` lists the keys and placeholder values only.
- The existing `backend-BluePrint/.env` points to remote hosts. It is not modified.

### Precedence
`run-with-env.cjs` merges the file for the chosen environment with the process environment, and the process environment wins. The merged result is what the backend receives. Every key in `.env` that points to a remote host (DB_HOST, REDIS_HOST) is overridden, so `.env` cannot change the target. Nest's ConfigModule and the TypeORM data source both keep existing process variables, so this holds at runtime.

## Safety guard
`backend-BluePrint/scripts/dev/local-env.cjs` (`checkLocalEnv`) refuses to run unless:
- `APP_ENV` matches the environment (`development` for dev and demo, `test` for test); production is always refused.
- `DB_HOST` and `REDIS_HOST` are loopback addresses.
- `DB_PORT` is 15432 and `REDIS_PORT` is 6399.
- `DB_USER` is `inventum_app` (never a superuser).
- `DB_NAME` is the approved name for that environment.

A loopback address alone is not treated as proof. `run-with-env.cjs` also checks the database comment marker. Unit tests: `node --test scripts/dev/local-env.test.cjs` (5 tests). Runtime refusals checked: remote host, port 5432, foreign database name.

## Commands
See STARTUP_COMMANDS.md. In short: `dev.ps1 setup | start | status | seed | verify | stop`.

## Verification
Results and screenshots are in `artifacts/local-verification/` (gitignored). The summary is in LOCAL_ENVIRONMENT_RECOVERY.md.
