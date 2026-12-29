#!/bin/bash
# First installation, from the unpacked release folder. With --prepare it stops before starting, ready for restore.sh.
. "$(dirname "$0")/common.sh"
[ ! -f .env ] || die "Already installed. Use ./update.sh."
version=$(cat VERSION)
echo "Loading the programs..."; docker load -q -i images.tar.gz
domain=${DOMAIN:-}; [ -n "$domain" ] || read -rp "Domain name, for example admin.example.org: " domain
key=${BACKUP_PUBLIC_KEY:-}; [ -n "$key" ] || read -rp "Backup PUBLIC key (starts with age1): " key
[[ "$key" == age1* ]] || die "That is not a public backup key. The guide says how to make one. Never put the private key on the server."
random() { od -An -tx1 -N24 /dev/urandom | tr -d ' \n'; }
cp .env.example .env
put COMPOSE_PROJECT_NAME "${COMPOSE_PROJECT_NAME:-cgmi}"; put CGMI_VERSION "$version"
put DOMAIN "$domain"; put PUBLIC_URL "${PUBLIC_URL:-https://$domain}"
put HTTP_PORT "${HTTP_PORT:-80}"; put HTTPS_PORT "${HTTPS_PORT:-443}"
put DB_OWNER_PASSWORD "$(random)"; put DB_APP_PASSWORD "$(random)"; put BACKUP_PUBLIC_KEY "$key"
mkdir -p backups status; chmod 755 status
if [ "$(id -u)" = 0 ] && [ -d /run/systemd/system ]; then
  here=$(pwd)
  for unit in cgmi.service cgmi-backup.service cgmi-backup.timer; do sed "s|@HERE@|$here|" "systemd/$unit" > "/etc/systemd/system/$unit"; done
  systemctl daemon-reload; systemctl enable cgmi.service; systemctl enable --now cgmi-backup.timer
else echo "Not a server with systemd: nightly backups are NOT scheduled."; fi
[ "${1:-}" != --prepare ] || { echo "Ready for ./restore.sh"; exit; }
dc up -d --wait api web core
./backup.sh
echo "Running at $(get PUBLIC_URL). Next: ./first-admin.sh"
