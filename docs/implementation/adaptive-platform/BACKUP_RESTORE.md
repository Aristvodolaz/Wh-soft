# Backup and restore check (PostgreSQL, synthetic data)

Scope: a real `pg_dump -Fc` and `pg_restore` round trip on the isolated local test instance. It uses synthetic data only. It is not a production backup procedure and does not establish production readiness (no WAL archiving, PITR, retention, or encryption of dumps).

> Since migration 070 the commands need `PGOPTIONS=-c app.system=on` and `--enable-row-security`: see `docs/development/BACKUP_RESTORE.md`. The record below is from before it.

## Tools and downloads

| Item | Value |
|---|---|
| PostgreSQL client tools | 16.14 (matches server 16.14) |
| Source URL | https://get.enterprisedb.com/postgresql/postgresql-16.14-1-windows-x64-binaries.zip |
| Archive size | 325,739,757 bytes |
| Archive SHA256 (computed locally) | `98af1417ba6a8dc30543e560e5407833a3b9e7cc7ed20e73b2006f3aa2f04663` |
| Published checksum | Not available (the `.sha256` sidecar URL returned AccessDenied) |
| Extracted to | `D:\Temp\claude\s\491663598037\scratchpad\infra\pg\extract\pgsql\bin` (only `bin`, 74 files) |
| `pg_dump --version` | `pg_dump (PostgreSQL) 16.14` |
| `pg_restore --version` | `pg_restore (PostgreSQL) 16.14` |
| `psql --version` | `psql (PostgreSQL) 16.14` |
| Server | `PostgreSQL 16.14, compiled by Visual C++ build 1944, 64-bit` |

Redis source build (for the E2E task, see `INFRASTRUCTURE.md`): https://download.redis.io/releases/redis-7.4.12.tar.gz, 3,551,536 bytes, SHA256 `56588ee1648539556f2b6cf4e873e3734afbbe40fa952fec2fcd6b6d7dae2924` (computed; no published checksum file on that site, the URL returned 404).

Nothing was installed system-wide. Connection values were passed through `PGHOST`, `PGPORT`, `PGUSER`, and `PGPASSWORD` (read from `scratchpad\pg-test.pw`, never printed).

## Databases

| Database | Role | State |
|---|---|---|
| `inventum_backup_src_test` | Source (synthetic) | Created for this task, migrated, seeded. Not overwritten after dump. |
| `inventum_restore_infra_test` | Restore target | Created for this task, empty before restore. |

Brief named the target `inventum_restore_test`. That name already existed on the server and was not created by this task, so it was not touched. The `_infra_` name was used.

## Step 1: source database

1. Create: `CREATE DATABASE inventum_backup_src_test ENCODING 'UTF8' TEMPLATE template0;` (exit 0).
2. Migrate with the project's own TypeORM migrations:
   ```
   cd backend-BluePrint
   set APP_ENV=test, DB_NAME=inventum_backup_src_test, DB_HOST=127.0.0.1, DB_PORT=15432, DB_USER=inventum_test, DB_SSL=false, DB_PASSWORD=<from file>
   npm run migration:run      -> exit 0
   ```
   Result: 25 migrations recorded in `typeorm_migrations` (matches the 25 files in `src/infrastructure/database/migrations`). The latest is `OrganizationProfileColumns1710000000026`.
   `migration:run:test` was not used: it loads `.env.test` with `override: true`, which points at another database.
3. Synthetic seed (`scratchpad\infra\backup\seed_synthetic.sql`, single transaction, exit 0):
   tenants 2, users 3, warehouses 2, products 6, inventory items 6, movements 10, orders 2, order items 2, reservations 2, picks 1. UUIDs use the `aaaaaaaa-`, `bbbbbbbb-`, `10000000-`, … prefixes. Names use `Synthetic` and `example.test`.

## Step 2: dump and readability

```
pg_dump -Fc --no-owner --no-privileges -d inventum_backup_src_test -f inventum_backup_src_test.dump   -> exit 0
pg_restore --list inventum_backup_src_test.dump > dump.toc.txt                                          -> exit 0
```

| Measure | Value |
|---|---|
| File | `D:\Temp\claude\s\491663598037\scratchpad\infra\backup\inventum_backup_src_test.dump` |
| Size | 108,335 bytes |
| SHA256 | `D1C73CB528DEB7FF89F02ECDD88B914D7B4D3ECDA8C0C06858844CC0ADCAEB16` |
| `pg_restore --list` | exit 0, 263 TOC entries |

## Step 3: restore

```
pg_restore --no-owner --no-privileges -d inventum_restore_infra_test inventum_backup_src_test.dump
```

Exit code **0**. stderr: **0 lines** (no warnings).

## Step 4: verification

All checks run with the same SQL file (`scratchpad\infra\backup\verify.sql`) on both databases, and the outputs were compared.

| Check | Source | Restored | Result |
|---|---|---|---|
| Base table count (public) | 26 | 26 | equal |
| `typeorm_migrations` rows | 25 | 25 | equal |
| `typeorm_migrations` names (ordered) | 25 names, first `CreateTenants1710000000001`, last `OrganizationProfileColumns1710000000026` | identical | equal |
| Rows: tenants | 2 | 2 | equal |
| Rows: products | 6 | 6 | equal |
| Rows: inventory_items | 6 | 6 | equal |
| Rows: inventory_movements | 10 | 10 | equal |
| Rows: orders | 2 | 2 | equal |
| Rows: order_items | 2 | 2 | equal |
| Rows: order_picks | 1 | 1 | equal |
| Rows: order_reservations | 2 | 2 | equal |
| Rows: warehouses | 2 | 2 | equal |
| Row content MD5 (per table, ordered by id) | all 9 tables | all 9 tables | identical |
| Inventory sums per tenant (quantity / reserved / items) | alpha 145 / 4 / 3; beta 268 / 10 / 3 | same | equal |
| FK constraints checked for tenant match | 30 | 30 | equal |
| Cross-tenant FK rows | 0 | 0 | equal |
| CHECK constraints | 24 | 24 | equal (same names) |
| Constraints by type (c/f/p/u) | 24 / 72 / 26 / 17 | same | equal |
| Indexes (public) | 106 | 106 | equal |
| Enum types and labels | identical | identical | equal |
| Rows checked for invalid values after restore | - | - | rejected by `chk_tenants_operational_profile`, `chk_tenants_subscription_status`, `ck_sync_operations_status` on both (probes rolled back, 0 rows left) |

### Schema-only dump comparison
`pg_dump --schema-only --no-owner --no-privileges` on each database:
- Source SHA256 (raw): `80BD03D24AF4849A89DEFDB956221A7F3FED0D9E3ED91A0843FFE0F99AE86F99`
- Restored SHA256 (raw): `ADCE8C46035F86C5CD236138FA74E3A40DA541C5BBCC08F9DA6AE6BA206B1679`

**The hashes differ, and this is not a schema difference.** Two causes were found:
1. PostgreSQL 16.14 writes a random `\restrict <key>` / `\unrestrict <key>` pair into each dump. Each dump has a different key, so the hashes always differ. Those two lines are excluded below.
2. Three CHECK constraints (`ck_sync_operations_status`, `chk_tenants_operational_profile`, `chk_tenants_subscription_status`) are stored with equivalent but differently cast expressions after the dump-and-restore round trip. Their text in `pg_get_constraintdef` differs (6 lines out of 139 constraint definitions), but their behavior is the same. The rejection probes above confirm this. Table, column, index, enum, and other constraint definitions are identical.

Schema-only dumps are therefore **not byte-identical**. The schema is equivalent in every checked dimension. Use the table, enum, index and constraint-definition comparisons above as the authoritative equality checks.

## Source database was not overwritten
The restore only reads the dump file and writes to the restore target. The source counts and content MD5 values were measured after the restore and match the restored database. No "before" snapshot was taken, so this shows the source was not changed in a way that breaks equality, not that its bytes are untouched.

## Reproduce
```
D:\...\infra\pg\extract\pgsql\bin\pg_dump.exe -Fc --no-owner --no-privileges -d inventum_backup_src_test -f <dump>
D:\...\infra\pg\extract\pgsql\bin\pg_restore.exe --list <dump>
D:\...\infra\pg\extract\pgsql\bin\pg_restore.exe --no-owner --no-privileges -d inventum_restore_infra_test <dump>
D:\...\infra\pg\extract\pgsql\bin\psql.exe -X -A -t -v ON_ERROR_STOP=1 -d <db> -f verify.sql
```
Run with `PGHOST=127.0.0.1 PGPORT=15432 PGUSER=inventum_test PGPASSWORD=<from file>`. The `<dump>` paths are in the scratchpad.

## Not covered
- Production backup scheduling, offsite copies, encryption, retention, and restore timing.
- Point-in-time recovery (WAL archiving).
- Dump of the real data. Only synthetic data was used.
- Restore into a different PostgreSQL major version.
