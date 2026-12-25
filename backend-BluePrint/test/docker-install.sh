#!/usr/bin/env bash
# Clean on-premise installation with docker compose, as a client does it: build, HTTPS, login, data, copy, restore.
# Refuses to touch an installed system: run it only on a machine without backend-BluePrint/.env (CI).
set -euo pipefail
cd "$(dirname "$0")/.."
[ ! -e .env ] || { echo '.env exists: this looks like a real installation' >&2; exit 1; }

secret() { openssl rand -hex 32; }
password=$(secret)
sed -e "s|^APP_ENV=.*|APP_ENV=production|" \
  -e "s|^WMS_DOMAIN=.*|WMS_DOMAIN=localhost|" \
  -e "s|^APP_CORS_ORIGIN=.*|APP_CORS_ORIGIN=https://localhost|" \
  -e "s|^DB_USER=.*|DB_USER=wms_api|" -e "s|^DB_PASSWORD=.*|DB_PASSWORD=$(secret)|" \
  -e "s|^DB_OWNER_USER=.*|DB_OWNER_USER=wms_owner|" -e "s|^DB_OWNER_PASSWORD=.*|DB_OWNER_PASSWORD=$(secret)|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(secret)|" \
  -e "s|^JWT_SECRET=.*|JWT_SECRET=$(secret)|" -e "s|^JWT_REFRESH_SECRET=.*|JWT_REFRESH_SECRET=$(secret)|" \
  .env.example > .env

step() { echo; echo "== $*"; }
expect() { [ "$2" = "$3" ] || { echo "FAILED: $1: expected '$3', got '$2'" >&2; exit 1; }; echo "ok: $1"; }
status() { curl -sS --cacert root.crt -o body.json -w '%{http_code}' "$@"; }
sql() { docker compose exec -T postgres psql -U wms_owner -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"; }
login() {
  expect "login $1" "$(status -c cookies.txt -H 'Content-Type: application/json' -H 'X-Client: web' \
    -d "{\"tenantSlug\":\"install-check\",\"email\":\"admin@example.invalid\",\"password\":\"$password\"}" \
    https://localhost/api/v1/auth/login)" 200
  token=$(grep -o '"accessToken":"[^"]*"' body.json | cut -d'"' -f4)
}
warehouses() {
  expect "warehouses $1" "$(status -H "Authorization: Bearer $token" https://localhost/api/v1/warehouses)" 200
  expect "saved warehouse is present $1" "$(grep -c '"INSTALL-1"' body.json)" 1
}

step 'Start'
docker compose up -d --build --wait --wait-timeout 300
docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt root.crt

step 'Proxy'
expect 'HTTP is redirected to HTTPS' "$(curl -s -o /dev/null -w '%{redirect_url}' http://localhost/login)" https://localhost/login
expect 'web panel' "$(status https://localhost/login)" 200
expect 'API health' "$(status https://localhost/api/health)" 200
expect 'websocket upgrade' "$(curl -s --http1.1 --cacert root.crt --max-time 5 -o /dev/null -w '%{http_code}' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  'https://localhost/socket.io/?EIO=4&transport=websocket' || true)" 101
expect 'panel does not call localhost:3030' "$(docker compose exec -T web sh -c 'grep -rl localhost:3030 .next/static | wc -l' | tr -d ' ')" 0
expect 'containers do not run as root' "$(docker compose exec -T api id -u)/$(docker compose exec -T web id -u)" 1001/1000

step 'Login and data'
hash=$(docker compose exec -T api node -e "console.log(require('bcryptjs').hashSync('$password', 12))")
sql wms_db "WITH t AS (INSERT INTO tenants (name, slug) VALUES ('Install check', 'install-check') RETURNING id)
  INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role, is_active)
  SELECT id, 'admin@example.invalid', '$hash', 'Install', 'Check', 'SUPER_ADMIN', true FROM t"
expect 'wrong password' "$(status -H 'Content-Type: application/json' \
  -d '{"tenantSlug":"install-check","email":"admin@example.invalid","password":"wrong-password"}' https://localhost/api/v1/auth/login)" 401
login 'over HTTPS'
expect 'refresh cookie is Secure and HttpOnly' "$(grep -c '^#HttpOnly_localhost.*TRUE' cookies.txt)" 1
expect 'create a warehouse' "$(status -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -d '{"name":"Install check","code":"INSTALL-1"}' https://localhost/api/v1/warehouses)" 201
warehouses 'after creation'

step 'Copy and restore into a new database'
docker compose exec -T backup sh /backup.sh once
copy=$(docker compose exec -T backup sh -c 'ls -t /backups/*.dump | head -1' | tr -d '\r')
sql wms_db "UPDATE warehouses SET code = 'CHANGED-AFTER-COPY'" # proves that the data below comes from the copy
docker compose exec -T backup createdb wms_restored
docker compose exec -T backup pg_restore --enable-row-security --no-owner --exit-on-error -d wms_restored "$copy"
sed -i 's|^DB_NAME=.*|DB_NAME=wms_restored|' .env
docker compose up -d --wait --wait-timeout 300
login 'after restore'
warehouses 'after restore'

step 'Restart keeps the data'
docker compose down
docker compose up -d --wait --wait-timeout 300
login 'after restart'
warehouses 'after restart'
echo; echo 'Installation check passed'
