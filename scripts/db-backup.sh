#!/usr/bin/env bash
# Back up the database to one file, and delete backups older than KEEP_DAYS.
#   DATABASE_URL=... scripts/db-backup.sh [folder]
# Needs pg_dump, of the same major version as the server or newer. With Neon,
# use the direct address, not the one with "-pooler".
set -euo pipefail
umask 077
: "${DATABASE_URL:?DATABASE_URL is not set}"
dir="${1:-backups}"
mkdir -p "$dir"
file="$dir/zen-$(date -u +%Y%m%dT%H%M%SZ).dump"
# Written under another name first: a file named .dump is always complete.
trap 'rm -f "$file.partial"' EXIT
pg_dump --format=custom --no-owner --no-acl --file="$file.partial" --dbname="$DATABASE_URL"
pg_restore --list "$file.partial" >/dev/null
mv "$file.partial" "$file"
find "$dir" -maxdepth 1 -name 'zen-*.dump' -mtime "+${KEEP_DAYS:-14}" -delete
echo "$file"
