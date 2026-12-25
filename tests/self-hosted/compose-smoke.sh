#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
compose=(docker compose -f "$root/deploy/compose.dev.yml" -p "flownotes-test-$$")
trap '"${compose[@]}" down --volumes >/dev/null 2>&1 || true' EXIT

"${compose[@]}" config -q
"${compose[@]}" up --build --wait
"${compose[@]}" exec -T sync flownotes-sync healthcheck
pairing=$("${compose[@]}" exec -T sync flownotes-sync admin pair --initial)
test -n "$pairing"
origin="http://127.0.0.1:${FLOWNOTES_DEV_PORT:-18080}"
instance_info="$(curl --fail --silent "$origin/v1/info")"
"${compose[@]}" restart sync
"${compose[@]}" up --wait
test "$(curl --fail --silent "$origin/v1/info")" = "$instance_info"
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$origin/v1/head")" = 401
test "$("${compose[@]}" exec -T sync id -u)" = 10001
printf '%s\n' 'Docker: servicio operativo, protegido y persistente tras reinicio.'
