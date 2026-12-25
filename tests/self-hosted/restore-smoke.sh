#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
runtime="$(mktemp -d)"
trap 'rm -rf "$runtime"' EXIT
if [[ -n "${FLOWNOTES_SYNC_BIN:-}" ]]; then
  bin="$FLOWNOTES_SYNC_BIN"
else
  cargo build --locked --manifest-path "$root/server/Cargo.toml"
  bin="${CARGO_TARGET_DIR:-$root/server/target}/debug/flownotes-sync"
fi
"$bin" --data-dir "$runtime/current" admin pair --initial >/dev/null
"$bin" --data-dir "$runtime/current" admin backup --output "$runtime/backup.sqlite"
"$bin" admin verify-backup "$runtime/backup.sqlite"
"$bin" --data-dir "$runtime/recovery" admin restore --source "$runtime/backup.sqlite" --recovery-only
"$bin" admin verify-backup "$runtime/recovery/sync.sqlite3"
if "$bin" --data-dir "$runtime/recovery" admin restore --source "$runtime/backup.sqlite" --recovery-only; then
  printf '%s\n' 'La recuperación no debe sobrescribir un servidor existente.' >&2
  exit 1
fi
printf '%s\n' 'Respaldo verificado y recuperación aislada.'
