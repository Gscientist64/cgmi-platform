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
fill() { address "http://localhost:$port"; (cd "$run" && node ../make-data.mjs "http://localhost:$port" "${1:-}"); }
# Opens a link to the demo and sets url and note. Pinggy closes a free link after 60 minutes. localhost.run has no such limit, but is slower.
open_link() {
  cp "$here/demo.yaml" "$run/"; dc up -d --wait api web core > /dev/null 2>&1 || true; url=""
  for service in "$1" localhost.run; do
    case "$service" in
      pinggy) export TUNNEL="-p 443 -R0:web:80 free@a.pinggy.io"; name='[a-z0-9.-]+\.pinggy-free\.link'; note="It closes by itself after 60 minutes. Run demo link again for a new address." ;;
      localhost.run) export TUNNEL="-R 80:web:80 nokey@localhost.run"; name='[a-z0-9.-]+\.lhr\.life'; note="If it stops working, run demo link again for a new address." ;;
      *) die "Use: demo link, or demo link localhost.run" ;;
    esac
    close_link; dc --profile link up -d --no-deps tunnel > /dev/null 2>&1 || true
    for _ in $(seq 40); do url=$(dc --profile link logs tunnel 2> /dev/null | grep -oE "https://$name" | tail -1) || true; [ -z "$url" ] || break; sleep 1; done
    if [ -n "$url" ]; then for _ in 1 2 3 4 5; do if curl -s -m 20 "$url/admin/login" | grep -q '<title>CGMI'; then address "$url"; return 0; fi; sleep 2; done; fi
    echo "  No working link from $service."; url=""
  done
  close_link; return 1
}
# Leaves the current address where the phone app looks for it: a long random topic on ntfy.sh, which keeps it for 12 hours.
tell() { [ ! -f "$run/app-topic.txt" ] || curl -s -m 15 -o /dev/null -d "$1" "https://ntfy.sh/$(cat "$run/app-topic.txt")" || true; }
case "${1:-}" in
  setup)
    [ -f "${2:-}" ] || die "Give the release file made by deploy/release.sh."
    [ ! -e "$run/.env" ] || die "The demo is already set up. Use: demo start"
    mkdir -p "$run"; tar -xzf "$2" -C "$run"; cp "$here/demo.yaml" "$run/"
    (cd "$run" && COMPOSE_PROJECT_NAME=cgmi-demo DOMAIN=:80 PUBLIC_URL="http://localhost:$port" HTTP_PORT="127.0.0.1:$port" HTTPS_PORT="127.0.0.1:$((port + 1))" BACKUP_PUBLIC_KEY=age1-the-demo-has-no-backups ./install.sh --prepare > /dev/null 2>&1) || die "Setup failed."
    rm "$run/images.tar.gz"; fill ;;
  start) ready; close_link; address "http://localhost:$port"; echo "Ready: http://localhost:$port/admin/cgmi"; echo "Sign-ins are in $run/SIGN-INS.txt" ;;
  link) ready; open_link "${2:-pinggy}" || die "No link today. The demo still works on this laptop: http://localhost:$port/admin/cgmi"; echo "Open to the internet: $url/admin/cgmi"; echo "$note"; echo "Close it afterwards: demo unlink" ;;
  run)
    echo; echo "  CGMI DEMO"; echo "  Starting. This takes a minute or two."
    [ -f "$run/.env" ] || die "Set up the demo first: demo setup <release file>"
    if ! docker info > /dev/null 2>&1; then
      echo "  Starting Docker Desktop..."; MSYS_NO_PATHCONV=1 cmd.exe /c start "" "C:\Program Files\Docker\Docker\Docker Desktop.exe"
      for _ in $(seq 90); do sleep 2; docker info > /dev/null 2>&1 && break; done; docker info > /dev/null 2>&1 || die "Docker Desktop did not start. Open it yourself, wait until it says it is running, then try again."
    fi
    trap 'tell closed; close_link' EXIT
    while true; do
      if open_link pinggy; then
        tell "$url"; printf '%s' "$url/admin/cgmi" | clip.exe 2> /dev/null || true
        echo; echo "  READY ($(date +%H:%M))"; echo "  Phone:  open the CGMI Demo app. It finds the demo by itself."
        echo "  Others: $url/admin/cgmi  (already copied, ready to paste)"; echo "  Laptop: http://localhost:$port/admin/cgmi"
      else
        tell closed; address "http://localhost:$port"; echo; echo "  No internet link right now. Trying again in a minute."; echo "  The demo still works on this laptop: http://localhost:$port/admin/cgmi"
      fi
      echo; echo "  Keep this window open and the laptop awake. Press Enter here to finish."
      misses=0
      while [ $misses -lt 2 ]; do
        if read -r -t 30; then echo "  Closing..."; tell closed; address "http://localhost:$port"; exit 0; fi
        if [ -n "$url" ] && curl -s -m 20 "$url/admin/login" | grep -q '<title>CGMI'; then misses=0; else misses=$((misses + 1)); fi
      done
      [ -z "$url" ] || echo "  The link has ended. Getting a new one..."
    done ;;
  unlink) ready; close_link; address "http://localhost:$port"; echo "The link is closed. The demo still works on this computer." ;;
  stop) ready; close_link; dc stop > /dev/null 2>&1; echo "Stopped. The data is kept." ;;
  reset) ready; [ -z "${2:-}" ] || [ "$2" = empty ] || die "Use: demo reset, or demo reset empty"; close_link; dc --profile tools down -v > /dev/null 2>&1; echo "Old demo data removed. Making new data..."; fill "${2:-}" ;;
  *) echo "Use: demo run | start | link | unlink | stop | reset" ;;
esac
