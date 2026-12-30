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
    ready; dc up -d --wait api web core > /dev/null 2>&1
    for try in 1 2 3; do
      close_link; dc --profile link up -d --no-deps tunnel > /dev/null 2>&1; url=""
      for _ in $(seq 20); do url=$(dc --profile link logs tunnel 2> /dev/null | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | grep -v '//api\.' | tail -1) || true; [ -z "$url" ] || break; sleep 1; done
      # Cloudflare sometimes needs a while to publish the name, and sometimes never does. Ask Cloudflare itself: asking this computer too early makes it remember "not found".
      for _ in $(seq 30); do [ -n "$url" ] || break; if curl -s -m 5 -H 'accept: application/dns-json' "https://cloudflare-dns.com/dns-query?name=${url#https://}&type=A" | grep -q '"Answer"'; then break 2; fi; sleep 1; done
      echo "No working link yet, attempt $try of 3."; url=""
    done
    [ -n "$url" ] || { close_link; address "http://localhost:$port"; die "Cloudflare gave no working link. The demo still works on this laptop: http://localhost:$port/admin/cgmi"; }
    address "$url"; echo "Open to the internet: $url/admin/cgmi"; echo "Close it afterwards: demo unlink" ;;
  unlink) ready; close_link; address "http://localhost:$port"; echo "The link is closed. The demo still works on this computer." ;;
  stop) ready; close_link; dc stop > /dev/null 2>&1; echo "Stopped. The data is kept." ;;
  reset) ready; close_link; dc --profile tools down -v > /dev/null 2>&1; echo "Old demo data removed. Making new data..."; fill ;;
  *) echo "Use: demo start | link | unlink | stop | reset" ;;
esac
