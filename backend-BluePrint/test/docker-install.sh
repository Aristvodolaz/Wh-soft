#!/usr/bin/env bash
# Clean on-premise installation with docker compose, as a client does it: build, HTTPS, login, data, copy, restore.
# Refuses to touch an installed system: run it only on a machine without backend-BluePrint/.env (CI).
set -euo pipefail
# The reason is visible in the summary of the run, without opening the log.
trap 'echo "::error::line $LINENO: $BASH_COMMAND" >&2' ERR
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
  -e "s|^BACKUP_COPY_DIR=.*|BACKUP_COPY_DIR=./offsite|" \
  .env.example > .env
mkdir offsite same-disk
sudo mount -t tmpfs tmpfs offsite # stands for the share of another machine

step() { echo; echo "== $*"; }
expect() { [ "$2" = "$3" ] || { echo "::error::$1: expected '$3', got '$2'"; exit 1; }; echo "ok: $1"; }
status() { curl -sS --cacert root.crt -o body.json -w '%{http_code}' "$@"; }
sql() { docker compose exec -T postgres psql -U wms_owner -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"; }
field() { grep -o "\"$1\":\"[^\"]*\"" body.json | head -1 | cut -d'"' -f4; }
login() { # <when> [organization]
  expect "login $1" "$(status -c cookies.txt -H 'Content-Type: application/json' -H 'X-Client: web' \
    -d "{\"tenantSlug\":\"${2:-install-check}\",\"email\":\"admin@example.invalid\",\"password\":\"$password\"}" \
    https://localhost/api/v1/auth/login)" 200
  token=$(field accessToken)
}
post() { status -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d "$2" "https://localhost/api/v1/$1"; }
# The command of ONPREM_INSTALL.md; prints its exit code. Here the password comes from stdin, a person types it.
first_admin() {
  local code=0
  echo "$password" | docker compose run --rm -T -e PLATFORM_BOOTSTRAP_EMAIL=admin@example.invalid migrate \
    node dist/infrastructure/database/scripts/platform-bootstrap.js "$@" > bootstrap.log 2>&1 || code=$?
  echo "$code"
}
warehouses() {
  expect "warehouses $1" "$(status -H "Authorization: Bearer $token" https://localhost/api/v1/warehouses)" 200
  expect "saved warehouse is present $1" "$(grep -c '"INSTALL-1"' body.json)" 1
}

step 'Check before the start'
sed 's|^DB_USER=.*|DB_USER=wms_owner|' .env > .env.good && mv .env .env.keep && mv .env.good .env
expect 'one role for the API and the tables is noticed' "$(sh deploy/wms.sh check | grep -c 'должны различаться')" 1
mv .env.keep .env
sh deploy/wms.sh check || true # the free space of this machine is not the subject

step 'Start'
docker compose up -d --build --wait --wait-timeout 300
docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt root.crt
expect 'every service is checked and healthy' "$(docker compose ps -q | xargs docker inspect -f '{{.State.Health.Status}}' | sort | uniq -c | xargs)" '6 healthy'

step 'Proxy'
expect 'HTTP is redirected to HTTPS' "$(curl -s -o /dev/null -w '%{redirect_url}' http://localhost/login)" https://localhost/login
expect 'web panel' "$(status https://localhost/login)" 200
expect 'API health' "$(status https://localhost/api/health)" 200
expect 'websocket upgrade' "$(curl -s --http1.1 --cacert root.crt --max-time 5 -o /dev/null -w '%{http_code}' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  'https://localhost/socket.io/?EIO=4&transport=websocket' || true)" 101
expect 'panel does not call localhost:3030' "$(docker compose exec -T web sh -c 'grep -rl localhost:3030 .next/static | wc -l' | tr -d ' ')" 0
expect 'containers do not run as root' "$(docker compose exec -T api id -u)/$(docker compose exec -T web id -u)" 1001/1000

step 'First administrator'
admins="SELECT count(*) FROM platform_admins"
expect 'refused without --production' "$(first_admin)/$(grep -c 'add --production' bootstrap.log)/$(sql wms_db "$admins")" 1/1/0
expect 'created with --production' "$(first_admin --production)/$(sql wms_db "$admins")" 0/1
expect 'password is not printed' "$(grep -c "$password" bootstrap.log || true)" 0
expect 'refused the second time' "$(first_admin --production)/$(sql wms_db "$admins")" 2/1

step 'First organization'
login 'of the platform administrator' inventum-platform
expect 'create' "$(post platform/organizations '{"name":"Install check","slug":"install-check","operationalProfile":"WMS","industryProfile":"GENERAL","provisioningKey":"install-check"}')" 201
org=$(field tenantId)
expect 'activate' "$(post "platform/organizations/$org/activate" '{"timeZone":"Europe/Moscow"}')" 200
expect 'invite its administrator' "$(post "platform/organizations/$org/invitations" \
  '{"email":"admin@example.invalid","firstName":"Install","lastName":"Check"}')" 201
expect 'accept the invitation' "$(status -H 'Content-Type: application/json' \
  -d "{\"token\":\"$(field token)\",\"password\":\"$password\"}" https://localhost/api/v1/auth/invitations/accept)" 201

step 'Login and data'
expect 'wrong password' "$(status -H 'Content-Type: application/json' \
  -d '{"tenantSlug":"install-check","email":"admin@example.invalid","password":"wrong-password"}' https://localhost/api/v1/auth/login)" 401
login 'over HTTPS'
expect 'refresh cookie is Secure and HttpOnly' "$(grep -c '^#HttpOnly_localhost.*TRUE' cookies.txt)" 1
expect 'create a warehouse' "$(post warehouses '{"name":"Install check","code":"INSTALL-1"}')" 201
warehouses 'after creation'

step 'Copy and restore into a new database'
docker compose exec -T backup sh /backup.sh once
docker compose exec -T backup sh /backup.sh check
sh deploy/wms.sh status
docker compose run --rm -T --no-deps -v "$PWD/test/backup-script.sh:/test.sh:ro" --entrypoint sh backup /test.sh /backup.sh
expect 'a folder on the same disk is refused' "$(BACKUP_COPY_DIR=./same-disk docker compose run --rm -T backup once 2>&1 |
  grep -c 'NOT SENT')/$(sudo ls same-disk | wc -l)" 1/0
copy=$(docker compose exec -T backup sh -c 'ls /copy/*.dump | tail -n 1' | tr -d '\r') # the restore uses the second copy
sql wms_db "UPDATE warehouses SET code = 'CHANGED-AFTER-COPY'" # proves that the data below comes from the copy
expect 'the second copy has its checksum' "$(docker compose exec -T backup sh -c 'cd /copy && sha256sum -c ./*.sha256 | grep -vc OK' | tr -d '\r')" 0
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
