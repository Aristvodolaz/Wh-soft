#!/bin/sh
# Daily copy of the database into /backups, then to /copy when BACKUP_COPY_DIR is set (a share of another machine).
# "backup.sh once" does it one time and exits.
set -eu
umask 077

prune() { find "$1" -maxdepth 1 -name "$PGDATABASE-*.dump" -mtime "+$BACKUP_KEEP_DAYS" -print -delete; }

backup() {
  file="/backups/$PGDATABASE-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # A copy gets its final name only when it is complete and readable.
  if pg_dump --enable-row-security -Fc -f "$file.part" && pg_restore --list "$file.part" >/dev/null; then
    mv "$file.part" "$file"
    echo "[backup] done: $file ($(stat -c %s "$file") bytes)"
    # Old copies go away only after a new one succeeded.
    prune /backups
  else
    rm -f "$file.part"
    echo "[backup] FAILED" >&2
    return 1
  fi
}

# Sends the newest copy; does nothing when it is already there.
send() {
  [ -n "${BACKUP_COPY_DIR:-}" ] || return 0
  # A share that is not mounted leaves an empty folder on this very disk: a copy there protects from nothing.
  if [ "$(stat -c %d /copy)" = "$(stat -c %d /backups)" ]; then
    echo "[backup] NOT SENT: $BACKUP_COPY_DIR is on the same disk, mount the share and restart this service" >&2
    return 1
  fi
  newest=$(ls "/backups/$PGDATABASE-"*.dump | tail -n 1)
  target="/copy/${newest##*/}"
  [ ! -e "$target" ] || return 0
  if cp "$newest" "$target.part" && cmp "$newest" "$target.part" && mv "$target.part" "$target"; then
    echo "[backup] sent: $BACKUP_COPY_DIR/${newest##*/}"
    prune /copy
  else
    rm -f "$target.part"
    echo "[backup] NOT SENT to $BACKUP_COPY_DIR" >&2
    return 1
  fi
}

if [ "${1:-}" = once ]; then backup && send; exit; fi

next=0
while true; do
  # The first copy is made at start. What failed, the copy or only its sending, is repeated in 15 minutes.
  if [ "$(date -u +%s)" -ge "$next" ] && backup; then
    now=$(date -u +%s)
    next=$((now + (BACKUP_HOUR_UTC * 3600 - now % 86400 + 86399) % 86400 + 1))
  fi
  left=$((next - $(date -u +%s)))
  if [ "$left" -gt 0 ] && send; then sleep "$left"; else sleep 900; fi
done
