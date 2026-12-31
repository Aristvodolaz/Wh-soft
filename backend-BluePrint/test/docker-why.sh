# Sourced by docker-install.sh and docker-upgrade.sh: the reason of a failure goes to the summary of the run.
# `start` keeps the output of compose, because a failed build leaves no container to ask.
start_log=$(mktemp)
up() { docker compose up -d --build --wait --wait-timeout 300 2>&1 | tee "$start_log"; }
# The CI machine itself sometimes holds port 443 on 127.0.0.2, which blocks the usual "all addresses". Then, once, name the
# holder and take only 127.0.0.1: other ports also make compose replace the proxy container, a restarted one can come up
# without its ports. Any other failure stays one.
start() {
  up && return
  grep -q 'address already in use' "$start_log" || return 1
  echo "::warning::a port is taken, one more try. $(sudo -n ss -Htanp '( sport = :80 or sport = :443 )' 2>&1 | head -n 5 | tr -s ' \n' ' ')" >&2
  # Compose reads this file by itself, and only in this folder: the old version is not affected.
  printf '%s\n' services: '  proxy:' "    ports: !override ['127.0.0.1:80:80', '127.0.0.1:443:443']" > docker-compose.override.yml
  up || return 1
}
why() { # <line> <command>
  echo "::error::line $1: $2" >&2
  { tail -n 15 "$start_log"; docker compose ps -a --format '{{.Service}} {{.Status}}'; docker compose logs --no-color --tail 12 migrate api; } 2>&1 |
    cut -c1-300 | sed 's/%/%25/g; s/\r/ /g' | awk '{printf "%s%%0A", $0}' | sed 's/^/::error::/; s/$/\n/' >&2 || true
}
trap 'why "$LINENO" "$BASH_COMMAND"' ERR
