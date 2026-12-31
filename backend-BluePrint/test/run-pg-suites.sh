#!/usr/bin/env bash
# Suites that need a real PostgreSQL (*.pg.spec.ts); plain `npm test` skips them.
# Usage: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD of a throwaway server and
#   run-pg-suites.sh <migrated database *_test>
# `inventum_r05_test`, another migrated copy, is for the outbox suite: it accepts only this name.
set -euo pipefail
cd "$(dirname "$0")/.."
case "$1" in *_test) ;; *) echo 'The database name must end with _test' >&2; exit 1 ;; esac
export DB_NAME="$1" PGOPTIONS='-c TimeZone=UTC'
for prefix in ORDERS STOCK PROVISIONING; do
  export "${prefix}_PG_HOST=$DB_HOST" "${prefix}_PG_PORT=$DB_PORT" "${prefix}_PG_USER=$DB_USER" \
    "${prefix}_PG_PASSWORD=$DB_PASSWORD" "${prefix}_PG_DATABASE=$DB_NAME"
done
RUN_STOCK_PG=1 RUN_ORG_PG=1 RUN_PROVISIONING_PG=1 RUN_MIGRATION_PG=1 npx jest --runInBand 'pg\.spec'
DB_NAME=inventum_r05_test RUN_EVENTS_PG=1 npx jest --runInBand outbox-worker
