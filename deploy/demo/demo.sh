#!/bin/bash
# The demo on this computer, with invented data only. Normally used through demo.cmd. See README.md.
set -euo pipefail
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); run="$here/run"; port=8095
die() { echo "$*" >&2; exit 1; }
dc() { (cd "$run" && docker compose --env-file .env -f production.yaml -f demo.yaml "$@"); }
ready() { [ -f "$run/.env" ] || die "Set up the demo first: demo setup <release file>"; docker info > /dev/null 2>&1 || die "Start Docker Desktop first, then try again."; }
address() { sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=$1|" "$run/.env"; dc up -d --wait api web core > /dev/null 2>&1 || die "The demo did not start. Try again in a minute."; }
close_link() { dc --profile link rm -sf tunnel > /dev/null 2>&1; }
fill() { address "http://localhost:$port"; (cd "$run" && node ../make-data.mjs "http://localhost:$port"); }
case "${1:-}" in
  setup)
    [ -f "${2:-}" ] || die "Give the release file made by deploy/release.sh."
    [ ! -e "$run/.env" ] || die "The demo is already set up. Use: demo start"
    mkdir -p "$run"; tar -xzf "$2" -C "$run"; cp "$here/demo.yaml" "$run/"
    (cd "$run" && COMPOSE_PROJECT_NAME=cgmi-demo DOMAIN=:80 PUBLIC_URL="http://localhost:$port" HTTP_PORT="127.0.0.1:$port" HTTPS_PORT="127.0.0.1:$((port + 1))" BACKUP_PUBLIC_KEY=age1-the-demo-has-no-backups ./install.sh --prepare > /dev/null 2>&1) || die "Setup failed."
    rm "$run/images.tar.gz"; fill ;;
  start) ready; close_link; address "http://localhost:$port"; echo "Ready: http://localhost:$port/admin/cgmi"; echo "Sign-ins are in $run/SIGN-INS.txt" ;;
  link)
    ready; cp "$here/demo.yaml" "$run/"; dc up -d --wait api web core > /dev/null 2>&1; url=""
    # Pinggy closes a free link after 60 minutes. localhost.run has no such limit, but is slower and may change the address.
    for service in "${2:-pinggy}" localhost.run; do
      case "$service" in
        pinggy) export TUNNEL="-p 443 -R0:web:80 free@a.pinggy.io"; name='[a-z0-9.-]+\.pinggy-free\.link'; note="It closes by itself after 60 minutes. Run demo link again for a new address." ;;
        localhost.run) export TUNNEL="-R 80:web:80 nokey@localhost.run"; name='[a-z0-9.-]+\.lhr\.life'; note="If it stops working, run demo link again for a new address." ;;
        *) die "Use: demo link, or demo link localhost.run" ;;
      esac
      close_link; dc --profile link up -d --no-deps tunnel > /dev/null 2>&1
      for _ in $(seq 40); do url=$(dc --profile link logs tunnel 2> /dev/null | grep -oE "https://$name" | tail -1) || true; [ -z "$url" ] || break; sleep 1; done
      if [ -n "$url" ]; then for _ in 1 2 3 4 5; do if curl -s -m 20 "$url/admin/login" | grep -q '<title>CGMI'; then break 2; fi; sleep 2; done; fi
      echo "No working link from $service."; url=""
    done
    [ -n "$url" ] || { close_link; address "http://localhost:$port"; die "No link today. The demo still works on this laptop: http://localhost:$port/admin/cgmi"; }
    address "$url"; echo "Open to the internet: $url/admin/cgmi"; echo "$note"; echo "Close it afterwards: demo unlink" ;;
  unlink) ready; close_link; address "http://localhost:$port"; echo "The link is closed. The demo still works on this computer." ;;
  stop) ready; close_link; dc stop > /dev/null 2>&1; echo "Stopped. The data is kept." ;;
  reset) ready; close_link; dc --profile tools down -v > /dev/null 2>&1; echo "Old demo data removed. Making new data..."; fill ;;
  *) echo "Use: demo start | link | unlink | stop | reset" ;;
esac
