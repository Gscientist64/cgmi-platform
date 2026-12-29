#!/bin/bash
# Puts a backup into a new, empty installation, checks every count, and starts it. It never overwrites existing data.
#   ./install.sh --prepare
#   ./restore.sh <backup file> <file with the private key>
. "$(dirname "$0")/common.sh"
[ $# = 2 ] && [ -f "$1" ] && [ -f "$2" ] || die "Usage, with full paths: ./restore.sh <backup file> <private key file>"
[ -f .env ] || die "Run ./install.sh --prepare first."
one_at_a_time
[ -z "$(dc ps -q api core)" ] || die "The system is already running here. Restore into a new, empty installation."
mkdir -p backups/restoring; trap 'rm -rf backups/restoring; tools clean < /dev/null' EXIT
cp "$1" backups/restoring/file.age
dc up -d --wait db
tools restore restoring/file.age < "$2"
dc up -d --wait api web core
echo "Restored and running at $(get PUBLIC_URL)"
