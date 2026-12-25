#!/bin/sh
# Daily copy of the database into /backups. "backup.sh once" makes one copy and exits.
# shortcut: copies stay on this machine, send /backups elsewhere before relying on them after a disk failure
set -eu
umask 077

backup() {
  file="/backups/$PGDATABASE-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # A copy gets its final name only when it is complete and readable.
  if pg_dump --enable-row-security -Fc -f "$file.part" && pg_restore --list "$file.part" >/dev/null; then
    mv "$file.part" "$file"
    echo "[backup] done: $file ($(stat -c %s "$file") bytes)"
    # Old copies go away only after a new one succeeded.
    find /backups -maxdepth 1 -name "$PGDATABASE-*.dump" -mtime "+$BACKUP_KEEP_DAYS" -print -delete
  else
    rm -f "$file.part"
    echo "[backup] FAILED" >&2
    return 1
  fi
}

if [ "${1:-}" = once ]; then backup; exit; fi

while true; do
  # The first copy is made at start, a failed one is repeated in 15 minutes.
  if backup; then
    sleep $(((BACKUP_HOUR_UTC * 3600 - $(date -u +%s) % 86400 + 86399) % 86400 + 1))
  else
    sleep 900
  fi
done
