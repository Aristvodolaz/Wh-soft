#!/bin/sh
# Copy of the database every 6 hours into /backups, then to /copy when BACKUP_COPY_DIR is set (a share of another machine).
# Every copy is read to the end before it counts. Once in BACKUP_CHECK_DAYS days a copy is really restored into
# a temporary database. The journal is /backups/backup.log.
#   backup.sh          the service        backup.sh health   is everything in order (healthcheck of the container)
#   backup.sh once     one copy now       backup.sh status   the same for a person
#   backup.sh check    one trial restore now
set -eu
umask 077
export LC_ALL=C

journal=/backups/backup.log
trial="${PGDATABASE}_backup_check" # dropped and created by the trial restore, never use this name

fail_config() {
  echo "[backup] FAILED: $1" >&2
  exit 2
}
number() { # <name> <value> <max>
  case $2 in '' | *[!0-9]* | 0?* | ??????????*) fail_config "$1: нужно целое число без нуля впереди, указано '$2'" ;; esac
  [ "$2" -le "$3" ] || fail_config "$1: значение $2 больше допустимого $3"
}
case $BACKUP_HOUR_UTC in 0?) BACKUP_HOUR_UTC=${BACKUP_HOUR_UTC#0} ;; esac # 08 is not a number for the shell
number BACKUP_HOUR_UTC "$BACKUP_HOUR_UTC" 23
number BACKUP_KEEP_DAYS "$BACKUP_KEEP_DAYS" 36500
number BACKUP_CHECK_DAYS "${BACKUP_CHECK_DAYS:=7}" 36500
number BACKUP_MIN_FREE_MB "${BACKUP_MIN_FREE_MB:=1024}" 100000000

log() {
  echo "[backup] $*"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" 2>/dev/null >> "$journal" || true # a full disk must not stop the service
}
free_mb() { df -Pk "$1" | awk 'NR == 2 { printf "%d", $(NF - 2) / 1024 }'; }
size_mb() { echo $(($(stat -c %s "$1") / 1048576 + 1)); }
query() { psql -XqtA -v ON_ERROR_STOP=1 "$@"; }
database_mb() { query -c 'SELECT pg_database_size(current_database()) / 1048576 + 1'; }
newest() { find "$1" -maxdepth 1 -name "$PGDATABASE-*.dump" | sort | tail -n 1; }
intact() { (cd "${1%/*}" && sha256sum -c "${1##*/}.sha256" > /dev/null 2>&1); }

room() { # <folder> <MB to write> <what for>
  have=$(free_mb "$1") || return 1
  [ "$have" -ge $(($2 + BACKUP_MIN_FREE_MB)) ] && return 0
  log "FAILED: не хватает места, $3: свободно $have МБ, нужно $2 МБ и запас $BACKUP_MIN_FREE_MB МБ" >&2
  return 1
}

# Less than half of the largest copy beside it: a new server with an empty database, or lost data.
shrunk() { # <folder> <copy>
  largest=$(find "$1" -maxdepth 1 -name "$PGDATABASE-*.dump" -exec stat -c %s {} + | sort -n | tail -n 1)
  [ "$(($(stat -c %s "$2") * 2))" -lt "$largest" ]
}

# Never removes the copy given as the newest, whatever the clock or the file dates say.
prune() { # <folder> <newest copy>
  if shrunk "$1" "$2"; then
    log "старые копии не удаляются: ${2##*/} больше чем вдвое меньше прежних" >&2
    return 0
  fi
  find "$1" -maxdepth 1 -name "$PGDATABASE-*.dump" ! -name "${2##*/}" -mtime "+$BACKUP_KEEP_DAYS" |
    while read -r old; do
      rm -f "$old" "$old.sha256"
      echo "[backup] removed: $old"
    done
}

# Left by a copy that was interrupted. A running one writes to its file all the time.
drop_unfinished() { find "$1" -maxdepth 1 -name "$PGDATABASE-*.part" -mmin +60 -delete; }

backup() {
  drop_unfinished /backups
  if [ -f "$journal" ] && [ "$(wc -l < "$journal")" -gt 5000 ]; then
    tail -n 2000 "$journal" > "$journal.part" && mv "$journal.part" "$journal"
  fi

  last=$(newest /backups)
  # The first copy is estimated by the size of the database, the next ones by the previous copy.
  if [ -n "$last" ]; then need=$(($(size_mb "$last") * 3 / 2)); else need=$(database_mb) || need=; fi
  [ -n "$need" ] || { log 'FAILED: база не отвечает' >&2; return 1; }
  room /backups "$need" 'копия не сделана' || return 1

  file="/backups/$PGDATABASE-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # A copy gets its final name only when it is complete: every table is in it and all its data can be read.
  if pg_dump --enable-row-security -Fc -f "$file.part" &&
    saved=$(pg_restore --list "$file.part" | grep -c ' TABLE DATA public ') &&
    [ "$saved" -ge "$(query -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" ] &&
    pg_restore -f /dev/null "$file.part" &&
    sum=$(sha256sum < "$file.part") &&
    echo "${sum%% *}  ${file##*/}" > "$file.sha256" &&
    mv "$file.part" "$file"; then
    log "done: $file ($(stat -c %s "$file") bytes, $saved tables)"
    # Old copies go away only after a new one succeeded.
    prune /backups "$file"
  else
    rm -f "$file.part" "$file.sha256"
    log 'FAILED: копия не сделана, причина в docker compose logs backup' >&2
    return 1
  fi
}

# Sends the newest copy; does nothing when it is already there.
send() {
  [ -n "${BACKUP_COPY_DIR:-}" ] || return 0
  # A share that is not mounted leaves an empty folder on this very disk: a copy there protects from nothing.
  if [ "$(stat -c %d /copy)" = "$(stat -c %d /backups)" ]; then
    log "NOT SENT: $BACKUP_COPY_DIR is on the same disk, mount the share and restart this service" >&2
    return 1
  fi
  newest=$(newest /backups)
  target="/copy/${newest##*/}"
  [ ! -e "$target" ] || return 0
  drop_unfinished /copy
  room /copy "$(size_mb "$newest")" "NOT SENT to $BACKUP_COPY_DIR" || return 1
  if intact "$newest" && cp "$newest" "$target.part" && cmp "$newest" "$target.part" &&
    cp "$newest.sha256" "$target.sha256" && mv "$target.part" "$target"; then
    log "sent: $BACKUP_COPY_DIR/${newest##*/}"
    prune /copy "$target"
  else
    rm -f "$target.part" "$target.sha256"
    log "NOT SENT to $BACKUP_COPY_DIR" >&2
    return 1
  fi
}

# Rows of every table that are older than the copy by an hour, so they had to get into it.
rows_before() { # <database> <moment of the copy>
  query -d "$1" -v moment="$2" << 'SQL'
SELECT format('SELECT %L, count(*) FROM public.%I WHERE created_at < (to_timestamp(%L, ''YYYYMMDD"T"HH24MISS"Z"'')::timestamp AT TIME ZONE ''UTC'') - interval ''1 hour''', table_name, table_name, :'moment')
FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND column_name = 'created_at' ORDER BY table_name \gexec
SQL
}

trial_restore() {
  if ! intact "$1"; then
    echo 'контрольная сумма не совпала'
    return 1
  fi
  need=$(database_mb) || return 1
  # Twice the reserve: the restore also fills the log of the database. /pgdata is the disk of the database.
  room /pgdata $((need + BACKUP_MIN_FREE_MB)) 'проверка восстановлением не проведена' || return 1
  dropdb --if-exists "$trial" && createdb -T template0 "$trial" || return 1
  pg_restore --enable-row-security --no-owner --exit-on-error -d "$trial" "$1" || return 1
  moment=${1##*-}
  live=$(rows_before "$PGDATABASE" "${moment%.dump}") && copy=$(rows_before "$trial" "${moment%.dump}") || return 1
  # Exact numbers differ, rows are deleted. A table with data whose copy is empty means that the copy is useless.
  printf '%s\n--\n%s\n' "$live" "$copy" | awk -F'|' '
    $0 == "--" { second = 1; next }
    !second { live[$1] = $2; next }
    { rows += $2; tables++ }
    live[$1] > 0 && $2 == 0 { print "таблица " $1 " в копии пуста"; bad = 1 }
    END { if (!bad) print "сверено таблиц " tables ", строк в них " rows + 0; exit bad }'
}

check() (
  # Two checks at once would drop the database of each other.
  flock -n 9 || { echo '[backup] проверка уже идёт' >&2; exit 1; }
  file=$(newest /backups)
  [ -n "$file" ] || { log 'CHECK FAILED: нет ни одной копии' >&2; exit 1; }
  start=$(date -u +%s)
  code=0
  if result=$(trial_restore "$file" 2>&1); then
    log "CHECK OK: ${file##*/} восстановлена за $(($(date -u +%s) - start)) с, $(printf '%s' "$result" | tail -n 1)"
    touch /backups/.check-ok
  else
    printf '%s\n' "$result" >&2
    log "CHECK FAILED: ${file##*/}: $(printf '%s' "$result" | tail -n 1)" >&2
    code=1
  fi
  dropdb --if-exists "$trial" || true
  exit "$code"
) 9> /tmp/backup-check.lock

check_due() {
  [ "$BACKUP_CHECK_DAYS" -gt 0 ] &&
    [ -z "$(find /backups -maxdepth 1 -name .check-ok -mmin "-$((BACKUP_CHECK_DAYS * 1440 - 60))")" ]
}
last_check() { grep -E ' CHECK (OK|FAILED)' "$journal" 2> /dev/null | tail -n 1; }

health() {
  code=0
  for d in /backups /copy; do
    [ "$d" = /backups ] || [ -n "${BACKUP_COPY_DIR:-}" ] || continue
    [ -n "$(find "$d" -maxdepth 1 -name "$PGDATABASE-*.dump" -size +0c -mmin -480)" ] && continue # one missed copy and two hours to make the next
    [ "$d" = /backups ] && echo 'нет копии новее 8 часов' || echo "на другой машине ($BACKUP_COPY_DIR) нет копии новее 8 часов"
    code=1
  done
  for d in /backups /copy; do
    file=$(newest "$d")
    [ -n "$file" ] && shrunk "$d" "$file" || continue
    echo "новая копия больше чем вдвое меньше прежних ($d), старые не удаляются. Проверьте, та ли это база; если данных и должно быть меньше, удалите прежние копии вручную"
    code=1
  done
  case $BACKUP_CHECK_DAYS:$(last_check) in 0:*) ;; *' CHECK FAILED'*) echo 'последняя проверка восстановлением не прошла'; code=1 ;; esac
  return $code
}

status() {
  code=0
  for d in /backups /copy; do
    if [ "$d" = /copy ] && [ -z "${BACKUP_COPY_DIR:-}" ]; then
      echo 'Вторая копия: НЕ НАСТРОЕНА, при потере диска пропадут и база, и копии (BACKUP_COPY_DIR)'
      continue
    fi
    [ "$d" = /backups ] && echo 'Копии на этом сервере:' || echo "Копии на другой машине ($BACKUP_COPY_DIR):"
    file=$(newest "$d")
    if [ -n "$file" ]; then
      if [ ! -e "$file.sha256" ]; then sum='нет (копия прежней версии)'; elif intact "$file"; then sum='совпала'; else sum='НЕ СОВПАЛА, копия повреждена'; code=1; fi
      echo "  последняя: ${file##*/}, $(size_mb "$file") МБ, $((($(date -u +%s) - $(stat -c %Y "$file")) / 3600)) ч назад"
      echo "  контрольная сумма: $sum"
      # umask closes the files here, but a network share takes the rights from its mount options.
      if [ -n "$(find "$d" -maxdepth 1 -name "$PGDATABASE-*.dump" -perm -004)" ]; then
        echo '  внимание: копии может прочитать любой пользователь этого сервера, ограничьте права каталога (для SMB: file_mode=0600,dir_mode=0700)'
      fi
    fi
    echo "  всего копий: $(find "$d" -maxdepth 1 -name "$PGDATABASE-*.dump" | wc -l), свободно $(free_mb "$d") МБ"
  done
  if [ "$BACKUP_CHECK_DAYS" = 0 ]; then echo 'Проверка восстановлением: отключена (BACKUP_CHECK_DAYS=0)'; else
    echo "Проверка восстановлением: $(last_check | grep . || echo 'ещё не проводилась')"
  fi
  echo "Последние ошибки (журнал backup.log в каталоге копий):"
  { grep -E ' (CHECK )?FAILED| NOT SENT' "$journal" 2> /dev/null || true; } | tail -n 3 | sed 's/^/  /' | grep . || echo '  нет'
  if problems=$(health); then echo 'Итог: копии в порядке'; else
    echo 'Итог: ТРЕБУЕТ ВНИМАНИЯ'
    printf '%s\n' "$problems" | sed 's/^/  /'
    code=1
  fi
  return $code
}

case ${1:-} in
  '') ;;
  once) backup && send; exit ;;
  check | health | status) "$1"; exit ;;
  *) fail_config "неизвестная команда '$1': once, check, health, status" ;;
esac

next=0
while true; do
  fresh=
  # The first copy is made at start. What failed, the copy or only its sending, is repeated in 15 minutes.
  if [ "$(date -u +%s)" -ge "$next" ] && backup; then
    now=$(date -u +%s)
    next=$((now + (BACKUP_HOUR_UTC * 3600 - now % 21600 + 21599) % 21600 + 1)) # every 6 hours, BACKUP_HOUR_UTC is one of them
    fresh=1
  fi
  sent=
  if [ "$next" -gt 0 ] && send; then sent=1; fi
  # Only after a new copy: a failed check is repeated after the next one, not every 15 minutes.
  if [ -n "$fresh" ] && check_due; then check || true; fi
  left=$((next - $(date -u +%s)))
  if [ "$left" -gt 0 ] && [ -n "$sent" ]; then sleep "$left"; else sleep 900; fi
done
