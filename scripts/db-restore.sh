#!/usr/bin/env bash
# Restore a backup into an EMPTY database, then compare every table with it.
#   TARGET_DATABASE_URL=... scripts/db-restore.sh backups/zen-....dump
# It never writes to a database that already has tables.
set -euo pipefail
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is not set}"
file="${1:?give the backup file}"
query() { psql --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --dbname="$TARGET_DATABASE_URL" "$@" | tr -d '\r'; }

if [ "$(query --command="SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" != 0 ]; then
  echo "The target database is not empty. Nothing was changed." >&2
  exit 1
fi
pg_restore --no-owner --no-acl --exit-on-error --single-transaction --dbname="$TARGET_DATABASE_URL" "$file"

# Rows of each table in the backup itself, so that activity on the live
# database since the backup does not matter.
expected=$(pg_restore --data-only --file=- "$file" | tr -d '\r' | awk '
  /^COPY / && !rows { table = $2; sub(/^public\./, "", table); rows = 1; count = 0; next }
  rows && $0 == "\\." { print table "=" count; rows = 0; next }
  rows { count++ }' | sort)
actual=$(query --command="SELECT format('SELECT %L || ''='' || count(*) FROM %I.%I;', tablename, schemaname, tablename) FROM pg_tables WHERE schemaname = 'public'" | query | sort)
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "The restored tables differ from the backup:" >&2
  diff <(echo "$expected") <(echo "$actual") >&2 || true
  exit 1
fi
echo "$actual"
echo "Restored: $(echo "$actual" | wc -l | tr -d ' ') tables, every row count matches the backup."
