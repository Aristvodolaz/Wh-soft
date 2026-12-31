#!/bin/sh
# For the administrator of the server. Run it in backend-BluePrint, it changes nothing:
#   sh deploy/wms.sh status   services, copies, free space, versions; exit code 1 when something needs attention
#   sh deploy/wms.sh check    before an installation or an upgrade: may it be started on this server
set -eu
cd "$(dirname "$0")/.."

docker info > /dev/null 2>&1 || {
  echo 'Docker не отвечает: проверьте systemctl status docker и права пользователя (sudo или группа docker)' >&2
  exit 1
}

problems=0
bad() { echo "  ПРОБЛЕМА: $*"; problems=$((problems + 1)); }
warn() { echo "  внимание: $*"; }
free_gb() { df -Pk "$1" 2> /dev/null | awk 'NR == 2 { printf "%d", $(NF - 2) / 1048576 }'; }
# The value docker compose will use; the file is not executed.
setting() { sed -n "s/^$1=//p" .env 2> /dev/null | tail -n 1 | tr -d "\r\"'"; }
container() { docker compose ps -a -q "$1" 2> /dev/null | head -n 1; }
running() { [ "$(docker inspect -f '{{.State.Running}}' "$(container "$1")" 2> /dev/null)" = true ]; }
database() { docker compose exec -T postgres sh -c "psql -XqtA -U \"\$POSTGRES_USER\" -d '$(database_name)' -c \"$1\"" 2> /dev/null < /dev/null; }
database_name() { name=$(setting DB_NAME); echo "${name:-wms_db}"; }

space() { # <what> <folder> <GB needed>
  free=$(free_gb "$2")
  if [ -z "$free" ]; then warn "$1: каталог $2 недоступен, место не проверено"; return; fi
  echo "  $1 ($2): свободно $free ГБ"
  [ "$free" -ge "$3" ] || bad "мало места, нужно не меньше $3 ГБ"
}
docker_dir() { docker info -f '{{.DockerRootDir}}'; }
backup_dir() {
  dir=$(setting BACKUP_DIR)
  dir=${dir:-./backups}
  [ -d "$dir" ] || dir=. # docker compose creates the folder at the first start
  echo "$dir"
}

services() {
  echo 'Службы:'
  for name in postgres redis migrate api web proxy backup; do
    id=$(container "$name")
    if [ -z "$id" ]; then
      if [ "$name" = proxy ]; then warn 'proxy: не создана (верно, если на сервере свой прокси)'; else bad "$name: не создана"; fi
      continue
    fi
    state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}} {{.State.ExitCode}} {{.RestartCount}}' "$id")
    # shellcheck disable=SC2086 # four words
    set -- $state
    case "$name $1 $2 $3" in
      'migrate exited '*' 0') echo '  migrate: выполнена' ;;
      migrate\ running\ *) echo '  migrate: выполняется' ;;
      migrate\ *) bad "migrate: обновление базы не прошло, см. docker compose logs migrate" ;;
      *' running healthy '*) echo "  $name: работает, перезапусков $4" ;;
      *' running starting '*) echo "  $name: запускается" ;;
      *' running unhealthy '*) bad "$name: работает с ошибкой, см. docker compose logs $name" ;;
      *' running '*) echo "  $name: работает (состояние не проверяется), перезапусков $4" ;;
      *) bad "$name: не работает ($1, код $3), см. docker compose logs $name" ;;
    esac
  done
}

versions() {
  echo 'Версии:'
  if running api; then
    echo "  система: $(docker compose exec -T api node -p "require('./package.json').version" < /dev/null), образ от $(docker inspect -f '{{.Created}}' "$(docker inspect -f '{{.Image}}' "$(container api)")" | cut -c 1-16)"
  fi
  if commit=$(git rev-parse --short HEAD 2> /dev/null); then echo "  файлы установки: коммит $commit"; fi
  if running postgres; then
    echo "  база: PostgreSQL $(database 'SHOW server_version' || true), последняя миграция $(database 'SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1' || true)"
  fi
  echo "  Docker $(docker version -f '{{.Server.Version}}'), Compose $(docker compose version --short)"
}

status() {
  services
  echo
  if running backup; then
    docker compose exec -T backup sh /backup.sh status < /dev/null || problems=$((problems + 1))
  else
    echo 'Копии базы:'
    bad 'служба backup не работает, новые копии не создаются'
  fi
  echo
  echo 'Место на дисках:'
  space 'образы и база' "$(docker_dir)" 5
  space 'копии базы' "$(backup_dir)" 2
  if running postgres; then echo "  размер базы: $(database 'SELECT pg_size_pretty(pg_database_size(current_database()))' || true)"; fi
  echo
  versions
}

check() {
  echo 'Программы:'
  compose=$(docker compose version --short 2> /dev/null | tr -d v) || compose=
  echo "  Docker $(docker version -f '{{.Server.Version}}'), Compose ${compose:-нет}"
  # --wait-timeout and waiting for a finished migrate
  echo "$compose" | awk -F. '{ exit !($1 > 2 || ($1 == 2 && $2 >= 17)) }' || bad 'нужен Docker Compose 2.17 или новее'
  echo 'Настройки (.env):'
  if [ ! -f .env ]; then
    bad 'нет файла .env, скопируйте .env.example и заполните'
  elif ! docker compose config -q; then
    bad 'docker compose не принимает настройки, причина выше'
  else
    for name in DB_USER DB_PASSWORD DB_OWNER_USER DB_OWNER_PASSWORD REDIS_PASSWORD JWT_SECRET JWT_REFRESH_SECRET WMS_DOMAIN; do
      case $(setting $name) in '' | '<'*) bad "$name не заполнена" ;; esac
    done
    [ "$(setting DB_USER)" != "$(setting DB_OWNER_USER)" ] || bad 'DB_USER и DB_OWNER_USER должны различаться'
    case ",$(setting APP_CORS_ORIGIN)," in *",https://$(setting WMS_DOMAIN),"*) ;; *) bad "APP_CORS_ORIGIN должна содержать https://$(setting WMS_DOMAIN)" ;; esac
    [ -n "$(setting BACKUP_COPY_DIR)" ] || warn 'BACKUP_COPY_DIR пуста: копии останутся только на этом сервере'
    [ "$(setting MOBILE_PIN_EXPIRES_IN)" != 8h ] || warn 'MOBILE_PIN_EXPIRES_IN=8h осталась от старой версии: терминал без связи дольше 8 часов попросит PIN, поставьте 12h'
    echo '  проверены'
  fi
  echo 'Сервер:'
  memory=$(awk '/^MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo)
  echo "  память: $memory МБ, ядер: $(nproc)"
  [ "$memory" -ge 3500 ] || bad 'для сборки и работы нужно не меньше 4 ГБ памяти'
  # Two images are built, and an upgrade may rewrite tables and indexes.
  size=0
  if running postgres; then size=$(database 'SELECT pg_database_size(current_database()) / 1073741824 + 1') || size=0; fi
  space 'образы и база' "$(docker_dir)" $((10 + 2 * ${size:-0}))
  space 'копии базы' "$(backup_dir)" $((2 + ${size:-0}))
  if running backup; then
    echo 'Копии базы:'
    if docker compose exec -T backup sh /backup.sh health < /dev/null; then echo '  в порядке'; else bad 'сначала исправьте копии'; fi
  elif running postgres; then
    warn 'служба копий не работает: сделайте копию базы вручную, без неё не обновляйте'
  fi
}

case ${1:-} in
  status | check) "$1" ;;
  *) sed -n '2,4s/^# *//p' "$0"; exit 2 ;;
esac
echo
if [ "$problems" = 0 ]; then echo 'ИТОГ: всё в порядке'; else
  echo "ИТОГ: требует внимания, проблем: $problems"
  exit 1
fi
