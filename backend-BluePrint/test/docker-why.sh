# Sourced by docker-install.sh and docker-upgrade.sh: the reason of a failure goes to the summary of the run.
# `start` keeps the output of compose, because a failed build leaves no container to ask.
start_log=$(mktemp)
start() { docker compose up -d --build --wait --wait-timeout 300 2>&1 | tee "$start_log" || return 1; }
why() { # <line> <command>
  echo "::error::line $1: $2" >&2
  { tail -n 15 "$start_log"; docker compose ps -a --format '{{.Service}} {{.Status}}'; docker compose logs --no-color --tail 12 migrate api; } 2>&1 |
    cut -c1-300 | sed 's/%/%25/g; s/\r/ /g' | awk '{printf "%s%%0A", $0}' | sed 's/^/::error::/; s/$/\n/' >&2 || true
}
trap 'why "$LINENO" "$BASH_COMMAND"' ERR
