#!/bin/bash
# Saves everything in one encrypted file in backups/. ChurchApps stops for a short time so the copy is complete. Runs every night by itself.
. "$(dirname "$0")/common.sh"
[ -n "$(get BACKUP_PUBLIC_KEY)" ] || die "Set BACKUP_PUBLIC_KEY in .env first."
one_at_a_time
trap 'result=$?; dc start api > /dev/null 2>&1; tools clean < /dev/null; [ $result = 0 ] || echo "BACKUP FAILED. Nothing new was saved." >&2; exit $result' EXIT # whatever happens, ChurchApps comes back
began=$SECONDS
dc stop api
tools snapshot < /dev/null
dc start api
echo "ChurchApps was stopped for $((SECONDS - began)) seconds."
dc run --rm -T --no-deps check < /dev/null
tools pack "cgmi-$(date -u +%Y%m%dT%H%M%SZ)" < /dev/null
