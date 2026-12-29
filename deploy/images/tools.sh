#!/bin/bash
# Runs inside the tools container. Called by backup.sh and restore.sh.
set -euo pipefail
umask 077
shopt -s nullglob

# One line per table with its number of rows, for every database, and one for the uploaded files. Usage: counts <folder with data, content>
counts() {
  psql -XAtq -F ' ' -v ON_ERROR_STOP=1 -c "SELECT 'cgmi/' || table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1] FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
  local db name queries
  for db in "$1/data/shared.sqlite" "$1"/data/churches/*.sqlite; do
    name=$(basename "$db" .sqlite)
    queries=$(sqlite3 "$db" "SELECT 'SELECT ''$name/' || name || ' '' || count(*) FROM \"' || name || '\";' FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name")
    sqlite3 -bail -separator ' ' "$db" <<< "$queries"
  done
  (cd "$1/content" && find . -type f -print0 | sort -z | xargs -0r cat | sha256sum | sed "s/ .*//; s/^/files\/content /"; echo "files/number $(find . -type f | wc -l)")
}

case "$1" in
  # While ChurchApps is stopped: copy its files, and dump our database at the same moment.
  snapshot)
    rm -rf /work/* && mkdir /work/b
    cp -a /data /content /keys /work/b/
    pg_dump -Fc -f /work/b/cgmi.dump
    counts /work/b > /work/b/counts.txt ;;
  # ChurchApps is running again and check-databases.mjs found no damage: encrypt the copy, and tidy up old backups.
  pack)
    pg_restore -l /work/b/cgmi.dump > /dev/null
    mkdir -p /backups/daily /backups/weekly
    rm -f /backups/daily/*.part
    out="/backups/daily/$2.tar.gz.age"
    tar -C /work/b --numeric-owner -czf - . | age -r "$BACKUP_PUBLIC_KEY" -o "$out.part"
    sync "$out.part"; mv "$out.part" "$out"
    week=$(date +%G-W%V); same=(/backups/weekly/"$week"-*)
    [ ${#same[@]} -gt 0 ] || cp -p "$out" "/backups/weekly/$week-$2.tar.gz.age"
    for keep in daily:7 weekly:4; do find "/backups/${keep%:*}" -name '*.age' | sort -r | tail -n "+$((${keep#*:} + 1))" | xargs -r rm --; done
    date -u +%Y-%m-%dT%H:%M:%SZ > /status/new; chmod 644 /status/new; mv /status/new /status/last-success
    echo "Saved $2: $(du -h "$out" | cut -f1), $(wc -l < /work/b/counts.txt) tables counted." ;;
  clean) rm -rf /work/* ;;
  # Into empty storage only. The private key comes on standard input and is never written down.
  restore)
    [ ! -e /data/shared.sqlite ] || { echo "ChurchApps data already exists here." >&2; exit 1; }
    [ "$(psql -XAtc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")" = 0 ] || { echo "The database is not empty." >&2; exit 1; }
    rm -rf /work/* && mkdir /work/b
    age -d -i - "/backups/$2" | tar -C /work/b --numeric-owner -xpzf -
    for part in data content keys; do cp -a "/work/b/$part/." "/$part/"; done
    psql -Xqc "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cgmi_app') THEN CREATE ROLE cgmi_app; END IF; END \$\$"
    pg_restore --exit-on-error --single-transaction -d "$PGDATABASE" /work/b/cgmi.dump
    counts "" > /work/now.txt
    if ! diff /work/b/counts.txt /work/now.txt; then echo "The restored data does not match the backup." >&2; exit 1; fi
    echo "Every count matches: $(wc -l < /work/now.txt) tables, $(awk '$1 !~ /^files/ {n += $2} END {print n}' /work/now.txt) rows."
    rm -rf /work/* ;;
  newkey) age-keygen ;;
  *) echo "Unknown command $1" >&2; exit 2 ;;
esac
