#!/usr/bin/env bash
# Upgrade of a working installation by the steps of docs/development/ONPREM_UPGRADE.md, then the way back.
# Refuses to touch an installed system: run it only on a machine without backend-BluePrint/.env (CI).
set -euo pipefail
cd "$(dirname "$0")/.."
[ ! -e .env ] || { echo '.env exists: this looks like a real installation' >&2; exit 1; }

old_release=0505379f3322d077dcd4aec45da3cb8e6ca537d8 # main before row-level security, the only older version that builds
new=$PWD
old=$(mktemp -d)/backend-BluePrint # same folder name = same compose project and volumes, as in a real upgrade
git cat-file -e "$old_release" 2>/dev/null || git fetch --depth 1 origin "$old_release"
git -C .. archive "$old_release" backend-BluePrint | tar -x -C "$(dirname "$old")"

secret() { openssl rand -hex 32; }
step() { echo; echo "== $*"; }
expect() { [ "$2" = "$3" ] || { echo "::error::$1: expected '$3', got '$2'"; exit 1; }; echo "ok: $1"; }
sql() { docker compose exec -T postgres psql -U wms_user -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"; }
totals() {
  sql "$1" "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM products), (SELECT count(*) FROM orders),
    (SELECT count(*) FROM tasks), (SELECT count(*) FROM inventory_movements), (SELECT sum(quantity) FROM inventory_items)"
}
login() { # <curl arguments and base address>; an account of the old demo data
  curl -sS -o "$new/body.json" -w '%{http_code}' -H 'Content-Type: application/json' \
    -d '{"tenantSlug":"blueprint-log","email":"dmytro.admin@blueprint.com","password":"Password123!"}' "${@:1:$#-1}" "${!#}/api/v1/auth/login"
}
start_old() {
  docker compose up -d --build
  # Any HTTP answer will do: the old version has no /api/health/live.
  for _ in $(seq 60); do curl -s -o /dev/null http://localhost:3030/ && return; sleep 2; done
  echo '::error::the old version did not start'; exit 1
}

step 'Old version with data'
cd "$old"
sed -e "s|^JWT_SECRET=.*|JWT_SECRET=$(secret)|" -e "s|^JWT_REFRESH_SECRET=.*|JWT_REFRESH_SECRET=$(secret)|" .env.example > .env
docker compose build api
docker compose run --rm -T api node node_modules/typeorm/cli.js -d dist/infrastructure/database/data-source.js migration:run > /dev/null
docker compose run --rm -T -e SEED_ADMIN_PASSWORD="$(secret)" api node dist/infrastructure/database/seeds/seed.js > /dev/null
start_old
expect 'login in the old version' "$(login http://localhost:3030)" 200
before=$(totals wms_db)
echo "users|products|orders|tasks|movements|stock: $before"

step 'Upgrade by the guide'
docker compose stop api
docker compose exec -T postgres pg_dump -U wms_user -d wms_db -Fc > "$new/before-rls.dump"
cp .env "$new/.env"
cd "$new"
sed -i -e "s|^DB_USER=.*|DB_USER=wms_api|" -e "s|^DB_PASSWORD=.*|DB_PASSWORD=$(secret)|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(secret)|" -e "s|^APP_CORS_ORIGIN=.*|APP_CORS_ORIGIN=https://localhost|" .env
printf '%s\n' DB_OWNER_USER=wms_user DB_OWNER_PASSWORD=wms_password WMS_DOMAIN=localhost WMS_TLS=internal >> .env
docker compose up -d --build --wait --wait-timeout 300
docker compose logs migrate | grep 'role wms_api is ready'
docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt root.crt

step 'The same data in the new version'
expect 'login with the old password' "$(login --cacert root.crt https://localhost)" 200
token=$(grep -o '"accessToken":"[^"]*"' body.json | cut -d'"' -f4)
expect 'totals did not change' "$(totals wms_db)" "$before"
expect 'API role is not a superuser' "$(sql wms_db "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'wms_api'")" f
expect 'the API shows the old warehouse' "$(curl -sS --cacert root.crt -H "Authorization: Bearer $token" \
  https://localhost/api/v1/warehouses | grep -c '"code"')" 1
order=$(sql wms_db "SELECT id FROM orders WHERE order_number = 'ORD-2026-0012' AND status = 'PACKED'")
expect 'an unfinished old order can be cancelled' "$(curl -sS --cacert root.crt -o /dev/null -w '%{http_code}' -X POST \
  -H "Authorization: Bearer $token" "https://localhost/api/v1/orders/$order/cancel")" 200
expect 'second start applies nothing' "$(docker compose run --rm -T migrate | grep -c 'migrations applied: 0')" 1

step 'Way back: the old version on the copy'
docker compose exec -T postgres createdb -U wms_user wms_before
docker compose exec -T postgres pg_restore -U wms_user --exit-on-error -d wms_before < before-rls.dump
docker compose down
cd "$old"
sed -i 's|^DB_NAME=.*|DB_NAME=wms_before|' .env
start_old
expect 'login in the old version again' "$(login http://localhost:3030)" 200
expect 'totals of the copy' "$(totals wms_before)" "$before"
echo; echo 'Upgrade check passed'
