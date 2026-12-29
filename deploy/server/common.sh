# Shared by the other scripts.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # only matters when testing on Windows
cd "$(dirname "${BASH_SOURCE[0]}")"
umask 077
die() { echo "$*" >&2; exit 1; }
dc() { docker compose --env-file .env -f production.yaml "$@"; }
tools() { dc run --rm -T --no-deps tools "$@"; }
get() { sed -n "s/^$1=//p" .env | tail -1; }
put() { grep -v "^$1=" .env > .env.new || true; echo "$1=$2" >> .env.new; mv .env.new .env; }
one_at_a_time() { if command -v flock > /dev/null; then exec 9> .lock; flock -n 9 || die "A backup, restore or update is already running."; fi; }
