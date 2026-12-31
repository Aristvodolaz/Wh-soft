#!/usr/bin/env bash
# Upgrade of a working installation by the steps of docs/development/ONPREM_UPGRADE.md, then the way back.
# Refuses to touch an installed system: run it only on a machine without backend-BluePrint/.env (CI).
set -euo pipefail
# The reason is visible in the summary of the run, without opening the log.
why() { # <line> <command>
  echo "::error::line $1: $2" >&2
  { docker compose ps -a --format '{{.Service}} {{.Status}}'; docker compose logs --no-color --tail 12 migrate api; } 2>&1 |
    cut -c1-300 | tail -40 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}' | sed 's/^/::error::/; s/$/\n/' >&2 || true
}
trap 'why "$LINENO" "$BASH_COMMAND"' ERR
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
# Fingerprint of everything a warehouse works with: who, what, how much, where, in which state.
state() { # <database>
  sql "$1" "
    SELECT 'users and roles', count(*), md5(string_agg((id, tenant_id, email, role, is_active, password_hash, pin_hash)::text, ',' ORDER BY id)) FROM users
    UNION ALL SELECT 'warehouses', count(*), md5(string_agg((id, tenant_id, code, name, is_active)::text, ',' ORDER BY id)) FROM warehouses
    UNION ALL SELECT 'cells', count(*), md5(string_agg((id, warehouse_id, zone_id, code, barcode, is_active)::text, ',' ORDER BY id)) FROM cells
    UNION ALL SELECT 'products', count(*), md5(string_agg((id, sku, barcode, name, is_active)::text, ',' ORDER BY id)) FROM products
    UNION ALL SELECT 'stock and reserves', count(*), md5(string_agg((id, product_id, cell_id, quantity, reserved_quantity, lot_number, serial_number, expiry_date)::text, ',' ORDER BY id)) FROM inventory_items
    UNION ALL SELECT 'orders', count(*), md5(string_agg((id, warehouse_id, order_number, type, status)::text, ',' ORDER BY id)) FROM orders
    UNION ALL SELECT 'order lines', count(*), md5(string_agg((id, order_id, product_id, requested_quantity, allocated_quantity, picked_quantity, status)::text, ',' ORDER BY id)) FROM order_items
    UNION ALL SELECT 'tasks', count(*), md5(string_agg((id, warehouse_id, type, status, assigned_to, order_id, product_id, quantity, from_cell_id, to_cell_id)::text, ',' ORDER BY id)) FROM tasks
    UNION ALL SELECT 'movements', count(*), md5(string_agg((id, inventory_item_id, type, quantity, from_cell_id, to_cell_id)::text, ',' ORDER BY id)) FROM inventory_movements"
}
same_state() { # <when> <fingerprint now>
  local was now
  while IFS='|' read -r -u 3 what was; do
    now=$(grep -F "$what|" <<< "$2" || true)
    expect "$1: $what" "${now#*|}" "$was"
  done 3<<< "$state_before"
}
login() { # <account of the old demo data> <curl arguments and base address>
  curl -sS -o "$new/body.json" -w '%{http_code}' -H 'Content-Type: application/json' \
    -d "{\"tenantSlug\":\"blueprint-log\",\"email\":\"$1@blueprint.com\",\"password\":\"Password123!\"}" "${@:2:$#-2}" "${!#}/api/v1/auth/login"
}
token() { grep -o '"accessToken":"[^"]*"' "$new/body.json" | cut -d'"' -f4; }
# <account> <method> <path> [body]; prints the HTTP code, the answer is in answer.json
api() {
  curl -sS --cacert root.crt -o answer.json -w '%{http_code}' -X "$2" -H "Authorization: Bearer ${tokens[$1]}" \
    -H 'Content-Type: application/json' ${4:+-d "$4"} "https://localhost/api/v1/$3"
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
expect 'login in the old version' "$(login dmytro.admin http://localhost:3030)" 200
before=$(totals wms_db)
state_before=$(state wms_db)
echo "users|products|orders|tasks|movements|stock: $before"

step 'Upgrade by the guide'
docker compose stop api
docker compose exec -T postgres pg_dump -U wms_user -d wms_db -Fc > "$new/before-rls.dump"
cp .env "$new/.env"
cd "$new"
sed -i -e "s|^DB_USER=.*|DB_USER=wms_api|" -e "s|^DB_PASSWORD=.*|DB_PASSWORD=$(secret)|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(secret)|" -e "s|^APP_CORS_ORIGIN=.*|APP_CORS_ORIGIN=https://localhost|" .env
printf '%s\n' DB_OWNER_USER=wms_user DB_OWNER_PASSWORD=wms_password WMS_DOMAIN=localhost WMS_TLS=internal >> .env
expect 'the old PIN setting is noticed' "$(sh deploy/wms.sh check | grep -c 'MOBILE_PIN_EXPIRES_IN=8h')" 1
docker compose up -d --build --wait --wait-timeout 300
docker compose logs migrate | grep 'role wms_api is ready'
docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt root.crt

step 'The same data in the new version'
declare -A tokens
for account in dmytro.admin ivan.manager stepan.worker; do
  expect "login with the old password: $account" "$(login "$account" --cacert root.crt https://localhost)" 200
  tokens[$account]=$(token)
done
token=${tokens[dmytro.admin]}
expect 'totals did not change' "$(totals wms_db)" "$before"
same_state 'did not change' "$(state wms_db)"
expect 'password of the API role is not in the log' "$(docker compose logs migrate | grep -ci 'PASSWORD' || true)" 0
expect 'employees: administrator, manager, worker' "$(api dmytro.admin GET users)/$(api ivan.manager GET users)/$(api stepan.worker GET users)" 200/200/403
expect 'API role is not a superuser' "$(sql wms_db "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'wms_api'")" f
expect 'the API shows the old warehouse' "$(curl -sS --cacert root.crt -H "Authorization: Bearer $token" \
  https://localhost/api/v1/warehouses | grep -c '"code"')" 1
order=$(sql wms_db "SELECT id FROM orders WHERE order_number = 'ORD-2026-0012' AND status = 'PACKED'")
expect 'an unfinished old order can be cancelled' "$(curl -sS --cacert root.crt -o /dev/null -w '%{http_code}' -X POST \
  -H "Authorization: Bearer $token" "https://localhost/api/v1/orders/$order/cancel")" 200
expect 'old employees belong to the only warehouse' "$(sql wms_db "SELECT count(*) FROM users u WHERE is_active AND NOT EXISTS
  (SELECT 1 FROM employee_warehouses w WHERE w.user_id = u.id) AND (SELECT count(*) FROM warehouses w WHERE w.tenant_id = u.tenant_id AND w.is_active) = 1")" 0
step 'Tasks of the old version'
receive=$(sql wms_db "SELECT t.id FROM tasks t JOIN orders o ON o.id = t.order_id WHERE t.type = 'RECEIVE' AND o.order_number = 'IN-2026-0001'")
line=$(sql wms_db "SELECT i.product_id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.order_number = 'IN-2026-0001' AND i.requested_quantity = 10")
cell=$(sql wms_db "SELECT c.id FROM cells c JOIN zones z ON z.id = c.zone_id JOIN tasks t ON t.warehouse_id = c.warehouse_id WHERE t.id = '$receive' AND z.type = 'RECEIVING' ORDER BY c.code LIMIT 1")
expect 'the worker still has the receipt task' "$(api stepan.worker GET tasks/my)/$(grep -c "$receive" answer.json)" 200/1
expect 'and starts it' "$(api stepan.worker POST "tasks/$receive/start")" 200
expect 'it cannot be closed without a scan' "$(api stepan.worker POST "tasks/$receive/complete" '{}')" 422
expect 'with a scan the goods are received' "$(api stepan.worker POST "tasks/$receive/complete" "{\"productId\":\"$line\",\"cellId\":\"$cell\",\"quantity\":10}")" 200
expect 'and are in stock' "$(sql wms_db "SELECT quantity FROM inventory_items WHERE product_id = '$line' AND cell_id = '$cell'")" 10
count=$(sql wms_db "SELECT id FROM tasks WHERE type = 'COUNT' AND status = 'ASSIGNED'")
expect 'an old count without goods can be cancelled' "$(api ivan.manager POST "tasks/$count/cancel")" 200
docker compose exec -T backup sh /backup.sh once
docker compose exec -T backup sh /backup.sh check # the upgraded data can be restored
expect 'second start applies nothing' "$(docker compose run --rm -T migrate | grep -c 'migrations applied: 0')" 1

step 'Way back: the old version on the copy'
docker compose exec -T postgres createdb -U wms_user wms_before
docker compose exec -T postgres pg_restore -U wms_user --exit-on-error -d wms_before < before-rls.dump
docker compose down
cd "$old"
sed -i 's|^DB_NAME=.*|DB_NAME=wms_before|' .env
start_old
expect 'login in the old version again' "$(login dmytro.admin http://localhost:3030)" 200
expect 'totals of the copy' "$(totals wms_before)" "$before"
same_state 'is back' "$(state wms_before)"
echo; echo 'Upgrade check passed'
