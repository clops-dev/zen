#!/usr/bin/env bash
# Build this version and put it in service on this server.
# First time: follow docs/release-runbook.md. It creates .env.production and
# .env.deploy; this script never invents a password or an address.
set -euo pipefail
cd "$(dirname "$0")"

for file in .env.production .env.deploy; do
  [ -f "$file" ] || { echo "$file is missing. See docs/release-runbook.md." >&2; exit 1; }
  chmod 600 "$file"
done
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "This folder has local changes. Commit or remove them first." >&2; exit 1; }

sha=$(git rev-parse --short HEAD)
image="zen-gateway:$sha"
compose() { docker compose --env-file .env.deploy -f docker-compose.prod.yml "$@"; }
previous=$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q gateway 2>/dev/null)" 2>/dev/null || true)

docker build --build-arg VERSION="$(sed -n 's/.*"version": "\(.*\)".*/\1/p' package.json | head -1)" --build-arg GIT_SHA="$sha" -t "$image" .
# IMAGE in the shell wins over the one in .env.deploy, which changes only when
# the new version works.
IMAGE="$image" compose up -d

for _ in $(seq 60); do
  if curl -fsS http://127.0.0.1:8787/readyz >/dev/null 2>&1; then
    sed -i '/^IMAGE=/d' .env.deploy && echo "IMAGE=$image" >> .env.deploy
    echo "In service: $image${previous:+ (before: $previous)}"
    exit 0
  fi
  sleep 2
done
echo "$image does not answer. Its last lines:" >&2
IMAGE="$image" compose logs --tail 40 gateway >&2
echo "Go back with: IMAGE=${previous:-<previous image>} docker compose --env-file .env.deploy -f docker-compose.prod.yml up -d" >&2
exit 1
