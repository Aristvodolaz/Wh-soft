# Backup / restore (local project PostgreSQL 127.0.0.1:15432)

Script: `backend-BluePrint/scripts/dev/backup-restore.cjs` (test: `node --test scripts/dev/backup-restore.test.cjs`).

```
cd backend-BluePrint
node scripts/dev/backup-restore.cjs [--source inventum_r05_upgrade_test] [--force] [--verify-only]
DB_NAME=inventum_restore_drill_test node scripts/dev/run-with-env.cjs test -- npm run migration:run   # expect "No migrations are pending"
```

What it does
1. Guards: source and target pass `checkLocalEnv(test)` and carry the `inventum-local:test` marker; the target can only be `inventum_restore_drill_test`.
2. Creates the target (cluster admin role from `.env.test`, owner `inventum_app`, marker) if it does not exist.
3. Refuses a non-empty target unless `--force` (force drops only schema `public` of `inventum_restore_drill_test`).
4. `pg_dump -Fc` (app role) -> `artifacts/backups/<db>-<ts>.dump` (gitignored) -> `pg_restore --no-owner --exit-on-error`. Passwords go through `PGPASSWORD` in the child environment only.
5. Read-only comparison of both databases: columns, indexes, constraints, per-table row count and md5 of all rows, per-tenant counts, stock sums, picks/shipments, movements, users, subscription fields, migrations (30), 030 diagnostics.

Restore mechanics: the PG17 client dump contains `SET transaction_timeout`, unknown to server 16, so `pg_restore` renders SQL (`-f -`), that line is dropped and `psql -1 -v ON_ERROR_STOP=1` applies it in one transaction. Constraint definitions are compared without `::varchar/::text` casts and parentheses (PG16 vs PG17 deparse differently, semantics equal).

Note: the older database `inventum_restore_test` (owner `inventum_test`, unknown provenance, 4 tenants) is deliberately never touched.

Client tools: `.local-infra/pg/bin` has no `pg_dump`/`pg_restore`; the script falls back to `D:\PostgreSQL\17\bin` (client only, server stays the project one on 15432; do not point it at 5432).

Operator restore: stop the app, `pg_restore --no-owner -h 127.0.0.1 -p 15432 -U inventum_app -d <empty db> <file>.dump`, run `migration:run`, run the script with `--verify-only` against a known-good source if available.

## After migration 070 (row-level security)

The policies also bind the owner of the tables. A dump taken by an ordinary owner without the setting below fails or misses rows, so use:

```
$env:PGOPTIONS = '-c app.system=on'
pg_dump    --enable-row-security -h <host> -p <port> -U <DB_OWNER_USER> -d <db> -Fc -f <file>.dump
pg_restore --enable-row-security -h <host> -p <port> -U <DB_OWNER_USER> -d <empty db> --no-owner --exit-on-error <file>.dump
```

`scripts/backup-restore.ps1` prints these commands. Run `deploy.js` after a restore: it creates the role of the API and its grants.
Drill of 2026-12-25 on a synthetic database: 141 checks, 0 differences. The docker compose installation makes a copy every 6 hours, sends it to another machine and restores it on trial, see `ONPREM_INSTALL.md` and `docs/business-plan/BACKUP_RESTORE_REPORT.md`.
