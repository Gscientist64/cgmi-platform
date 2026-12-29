#!/bin/bash
# Builds everything into one file for the server. Run in Ubuntu (WSL2), with Node 24 on the PATH and Docker Desktop running.
#   bash deploy/release.sh <ChurchApps folder made by churchapps/setup.sh> <output folder>
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); ca=$(cd "$1" && pwd); mkdir -p "$2"; out=$(cd "$2" && pwd)
DOCKER=${DOCKER:-$(command -v docker || echo "/mnt/c/Program Files/Docker/Docker/resources/bin/docker.exe")}
v=$(date +%Y%m%d)-$(git -C "$here" rev-parse --short HEAD); [ -z "$(git -C "$here" status --porcelain)" ] || v+=-$(date +%H%M%S)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
build() { "$DOCKER" build -q -t "$1:$v" -f "$2" - > /dev/null && echo "built $1"; } # the files come on standard input
tar -C "$ca/Api" --exclude=./node_modules --exclude=./.git --exclude=./.storage --exclude=./dist -cf - . | build cgmi-churchapps Dockerfile & a=$!
tar -C "$here/../cgmi-core" --exclude=./node_modules --exclude='./.env' -cf - . | build cgmi-core Dockerfile & b=$!
tar -C "$here" -cf - images | build cgmi-tools images/tools.Dockerfile & c=$!
(bash "$here/build-admin.sh" "$ca/B1Admin" "$work/dist" > "$work/admin.log" 2>&1 || { tail -20 "$work/admin.log"; exit 1; }
 cp -r "$here/Caddyfile" "$here/images" "$work/"; tar -C "$work" -cf - Caddyfile images dist | build cgmi-web images/web.Dockerfile) & d=$!
for p in $a $b $c $d; do wait "$p"; done
mkdir "$work/release"; cp -r "$here/server/." "$work/release/"; rm -f "$work/release/.env"; echo "$v" > "$work/release/VERSION"; chmod +x "$work/release/"*.sh
"$DOCKER" save "cgmi-web:$v" "cgmi-churchapps:$v" "cgmi-core:$v" "cgmi-tools:$v" postgres:17-alpine | gzip -1 > "$work/release/images.tar.gz"
tar -C "$work/release" -czf "$out/cgmi-$v.tar.gz" .
echo "$out/cgmi-$v.tar.gz"
