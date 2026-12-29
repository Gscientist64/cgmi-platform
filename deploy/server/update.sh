#!/bin/bash
# After unpacking a new release over this folder: backs up, then switches to it. "./update.sh --back" returns to the previous version.
. "$(dirname "$0")/common.sh"
now=$(get CGMI_VERSION)
if [ "${1:-}" = --back ]; then
  next=$(get PREVIOUS_VERSION); [ -n "$next" ] || die "There is no previous version."
else
  next=$(cat VERSION); [ "$next" != "$now" ] || die "Version $now is already running."
  docker load -q -i images.tar.gz
  ./backup.sh
fi
put CGMI_VERSION "$next"; put PREVIOUS_VERSION "$now"
if dc up -d --wait api web core; then echo "Now running $next. Before: $now"
else die "Version $next did not start. Go back with ./update.sh --back. If that fails too, restore the backup made just now into a new folder."; fi
