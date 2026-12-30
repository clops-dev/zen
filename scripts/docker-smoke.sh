#!/usr/bin/env bash
# Build the production image, start it with an empty database, and check it.
# Everything it creates is named zen-smoke-* and removed at the end.
#   scripts/docker-smoke.sh            build, then test
#   scripts/docker-smoke.sh <image>    test an image that exists
set -euo pipefail
cd "$(dirname "$0")/.."
image="${1:-}"
name="zen-smoke-$$"
port="${SMOKE_PORT:-18799}"
trap 'docker rm -f "$name-gw" "$name-db" >/dev/null 2>&1 || true; docker network rm "$name" >/dev/null 2>&1 || true' EXIT
fail() { echo "FAIL: $1" >&2; docker logs --tail 30 "$name-gw" >&2 2>/dev/null || true; exit 1; }

if [ -z "$image" ]; then
  image="zen-gateway:smoke"
  docker build --build-arg VERSION=1.0.0 --build-arg GIT_SHA="$(git rev-parse --short HEAD)" -t "$image" .
fi

docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" -e POSTGRES_PASSWORD=smoke postgres:17-alpine >/dev/null
for _ in $(seq 60); do docker exec "$name-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done

secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
settings=(
  -e DATABASE_URL="postgresql://postgres:smoke@$name-db:5432/postgres"
  -e SESSION_SECRET="$(secret)" -e PROVIDER_KEY_SECRET="$(secret)"
  -e ADMIN_EMAIL=admin@example.com -e ADMIN_PASSWORD="$(secret)"
  -e WEB_URL=https://nezcode.example.com -e METRICS_BEARER_TOKEN=smoke
)

# A wrong public address must stop the start, with a reason.
if refused=$(docker run --rm --network "$name" "${settings[@]}" -e APP_URL=http://192.168.1.10:8787 "$image" 2>&1); then
  fail "the gateway started with a private APP_URL"
fi
grep -q "APP_URL must" <<<"$refused" || fail "no clear message for a bad APP_URL"

docker run -d --name "$name-gw" --network "$name" -p "127.0.0.1:$port:8787" "${settings[@]}" -e APP_URL=https://nezcode.example.com "$image" >/dev/null
base="http://127.0.0.1:$port"
for _ in $(seq 60); do curl -fsS "$base/readyz" >/dev/null 2>&1 && break; sleep 1; done
expect() {
  local got
  got=$(curl -s -o /dev/null -w '%{http_code}' "${@:3}" "$base$2")
  [ "$got" = "$1" ] || fail "$2 answered $got, expected $1"
  echo "ok $2 $got"
}
expect 200 /readyz
expect 200 /version
expect 200 /nezcode
expect 200 /nezcode/privacy
expect 200 /nezcode/brand/nezcode-icon.svg
expect 200 /admin2
expect 200 /signup
expect 401 /metrics
expect 200 /metrics -H "Authorization: Bearer smoke"
expect 401 /v1/models
# The sites are really in the image, not a placeholder page.
for site in nezcode admin2; do
  asset=$(curl -fsS "$base/$site" | grep -oE "/$site/assets/[^\"]+\.js" | head -1)
  [ -n "$asset" ] || fail "/$site has no script"
  expect 200 "$asset"
done
[ "$(docker exec "$name-gw" id -u)" != 0 ] || fail "the gateway runs as root"
docker exec "$name-gw" bun run src/ops/alerts.ts || fail "the alert command"
docker stop --time 35 "$name-gw" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name-gw")" = 0 ] || fail "the gateway did not stop cleanly"
echo "PASS: $image"
