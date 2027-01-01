#!/bin/sh
# deploy/backup.sh against a real PostgreSQL: complete copies, rotation, full disk, damaged files, trial restore.
# Needs PGHOST, PGUSER, PGPASSWORD of a test server, the PostgreSQL client tools, and /dev/shm as the "other disk".
# Works in databases backup_test_<pid>* and in temporary folders only. docker-install.sh runs it in the backup image.
set -eu
script=${1:-$(dirname "$0")/../deploy/backup.sh}
T=$(mktemp -d)
C=$(mktemp -d /dev/shm/copy.XXXXXX)
export PGDATABASE="backup_test_$$" PGOPTIONS='-c app.system=on'
export BACKUP_HOUR_UTC=0 BACKUP_KEEP_DAYS=14 BACKUP_CHECK_DAYS=7 BACKUP_MIN_FREE_MB=1 BACKUP_COPY_DIR=
trap 'rm -rf "$T" "$C"; dropdb --if-exists "$PGDATABASE"; dropdb --if-exists "${PGDATABASE}_backup_check"; psql -Xqd postgres -c "DROP ROLE IF EXISTS \"$PGDATABASE\""' EXIT
mkdir "$T/b" "$T/d"
sed -e "s#/backups#$T/b#g" -e "s#/copy#$C#g" -e "s#/pgdata#$T/d#g" -e "s#/tmp/backup-check#$T/check#" \
  -e 's/sleep 900/sleep 1/' -e 's/sleep "$left"/echo "next at $next"; sleep 5/' "$script" > "$T/s.sh"

expect() { [ "$2" = "$3" ] || { echo "FAIL: $1: expected '$3', got '$2'"; cat "$T/o"; exit 1; }; echo "ok: $1"; }
run() { code=0; sh "$T/s.sh" "$@" > "$T/o" 2>&1 || code=$?; echo "$code"; }
sql() { psql -Xqc "$1"; }
said() { grep -c "$1" "$T/o" || true; }
copies() { find "$1" -name "$PGDATABASE-*.dump" | wc -l | tr -d ' '; }
last() { find "$T/b" -name "$PGDATABASE-*.dump" | sort | tail -n 1; }

createdb -T template0 "$PGDATABASE"
sql "CREATE TABLE goods (id int PRIMARY KEY, created_at timestamptz DEFAULT now() - interval '2 hours');
  INSERT INTO goods SELECT generate_series(1, 20000);
  ALTER TABLE goods ENABLE ROW LEVEL SECURITY; ALTER TABLE goods FORCE ROW LEVEL SECURITY;
  CREATE POLICY p ON goods USING (current_setting('app.system', true) = 'on');
  CREATE ROLE \"$PGDATABASE\"; ALTER TABLE goods OWNER TO \"$PGDATABASE\""

expect 'status without copies is a problem' "$(run status)/$(said 'нет копии новее 8 часов')" 1/1
expect 'copy' "$(run once)/$(copies "$T/b")/$(ls "$T/b"/*.sha256 | wc -l | tr -d ' ')" 0/1/1
expect 'trial restore' "$(run check)/$(said 'CHECK OK.*сверено таблиц 1, строк в них 20000')" 0/1
expect 'nothing is left of it' "$(psql -XtAc "SELECT count(*) FROM pg_database WHERE datname = '${PGDATABASE}_backup_check'")" 0
expect 'health' "$(run health)" 0
expect 'status' "$(run status)/$(said 'копии в порядке')/$(said 'НЕ НАСТРОЕНА')" 0/1/1
chmod 600 "$(last)"
expect 'a closed copy: no warning' "$(run status)/$(said 'любой пользователь')" 0/0
chmod 644 "$(last)"
expect 'a copy open to everybody is noticed' "$(run status)/$(said 'любой пользователь')" 0/1

old=$(last)
touch -t "$(date -d "@$(($(date +%s) - 9 * 3600))" +%Y%m%d%H%M)" "$old"
expect 'a copy of 9 hours ago is too old' "$(run health)/$(said 'нет копии новее 8 часов')" 1/1
touch "$old"
# A power failure can leave the name without the contents.
cp "$old" "$T/good" && : > "$old"
expect 'an empty copy does not count' "$(run health)/$(said 'нет копии новее 8 часов')/$(run status)/$(said 'НЕ СОВПАЛА')" 1/1/1/1
cp "$T/good" "$old"

sleep 1
expect 'no space: refused, the copy stays' "$(BACKUP_MIN_FREE_MB=99999999 run once)/$(said 'не хватает места')/$(copies "$T/b")" 1/1/1
expect 'no space for the trial restore' "$(BACKUP_MIN_FREE_MB=99999999 run check)/$(said 'CHECK FAILED')" 1/1
expect 'then unhealthy' "$(run health)/$(said 'восстановлением не прошла')" 1/1
expect 'wrong setting' "$(BACKUP_KEEP_DAYS=abc run once)/$(said 'BACKUP_KEEP_DAYS')" 2/1
expect 'hour with a zero' "$(BACKUP_HOUR_UTC=08 run health)" 1

# Everything here is older than the limit, the newest copy included: a wrong clock must not remove it.
touch -t 202001010000 "$(last)"
: > "$T/b/$PGDATABASE-20200101T000000Z.dump"; touch -t 202001010000 "$T/b/$PGDATABASE-20200101T000000Z.dump"
: > "$T/b/other-20200101T000000Z.dump"; touch -t 202001010000 "$T/b/other-20200101T000000Z.dump"
expect 'failed copy removes nothing' "$(PGUSER=nobody_here run once)/$(copies "$T/b")" 1/2
expect 'rotation after a good copy, foreign files stay' "$(run once)/$(copies "$T/b")/$(ls "$T/b"/other-* | wc -l | tr -d ' ')" 0/1/1

expect 'the same disk is refused' "$(BACKUP_COPY_DIR=/x run health)/$(said 'на другой машине')" 1/1
sleep 1
expect 'sent to the other disk' "$(BACKUP_COPY_DIR=/x run once)/$(copies "$C")/$(cd "$C" && sha256sum -c ./*.sha256 > /dev/null && echo good)" 0/1/good
expect 'health with both' "$(run check > /dev/null; BACKUP_COPY_DIR=/x run health)" 0

# A new server sends the copy of its empty database to the real ones: they stay, however old and however often.
head -c 3000000 /dev/urandom > "$C/$PGDATABASE-20200101T000000Z.dump"
touch -t 202001010000 "$C/$PGDATABASE-20200101T000000Z.dump"
for n in 1 2; do
  sleep 1
  expect "a much smaller copy removes nothing, time $n" "$(BACKUP_COPY_DIR=/x run once)/$(said 'старые копии не удаляются')/$(ls "$C/$PGDATABASE-20200101T000000Z.dump" | wc -l | tr -d ' ')" 0/1/1
done
expect 'and it is noticed' "$(BACKUP_COPY_DIR=/x run health)/$(said 'больше чем вдвое меньше')/$(BACKUP_COPY_DIR=/x run status)" 1/1/1
head -c 1000 /dev/urandom > "$C/$PGDATABASE-20200101T000000Z.dump"
touch -t 202001010000 "$C/$PGDATABASE-20200101T000000Z.dump"
sleep 1
expect 'a usual old copy is removed' "$(BACKUP_COPY_DIR=/x run once)/$(ls "$C" | grep -c 20200101 || true)" 0/0

size=$(stat -c %s "$(last)")
cp "$(last)" "$T/good"
dd if=/dev/zero of="$(last)" bs=1 seek=$((size / 2)) count=64 conv=notrunc 2> /dev/null
expect 'damaged copy is found' "$(run check)/$(said 'CHECK FAILED')/$(run status)/$(said 'НЕ СОВПАЛА')" 1/1/1/1
cp "$T/good" "$(last)"

# A copy that lost its rows but is readable: only the comparison with the live database sees it.
sql "CREATE TABLE keep AS SELECT * FROM goods; DELETE FROM goods"
sleep 1
expect 'copy of an emptied table' "$(run once)" 0
sql 'INSERT INTO goods SELECT * FROM keep'
expect 'empty table in the copy is found' "$(run check)/$(said 'CHECK FAILED.*goods в копии пуста')" 1/1
sql 'DROP TABLE keep'

# The service itself: copies, checks, waits. A copy that cannot be sent is repeated without a new dump.
rm -f "$T/b/$PGDATABASE"-* "$T/b/.check-ok"
sh "$T/s.sh" > "$T/o" 2>&1 & pid=$!
for _ in $(seq 60); do [ "$(said 'CHECK OK')" = 1 ] && break; sleep 1; done
for _ in $(seq 10); do [ "$(said 'next at')" -gt 0 ] && break; sleep 1; done
next=$(sed -n 's/^next at //p' "$T/o" | head -n 1)
expect 'service: the next copy is within 6 hours, at 0, 6, 12 or 18' "$((next % 21600))/$((next > $(date +%s) && next <= $(date +%s) + 21600))" 0/1
expect 'service: copy and check at start' "$(said 'done:')/$(said 'CHECK OK')/$(run health)" 1/1/0
kill "$pid"
echo 'Backup script check passed'
