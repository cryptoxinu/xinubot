#!/bin/bash
# run.sh <folder for the figures> [rounds]: builds, runs the tasks and leaves nothing behind.
set -eu
out="${1:?usage: run.sh <folder for the figures> [rounds]}"; rounds="${2:-5}"
here="$(cd "$(dirname "$0")" && pwd)"; port=8437
mkdir -p "$out"; out="$(cd "$out" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/e4.XXXXXX")"
site=0
finish() {
  [ "$site" = 0 ] || kill "$site" 2>/dev/null || true
  pkill -f "user-data-dir=$work" 2>/dev/null || true
  sleep 1
  rm -rf "$work"
}
trap finish EXIT
swift build --package-path "$here" --scratch-path "$work/build"
node "$here/site.mjs" "$port" "$work/sent.txt" & site=$!
"$work/build/debug/e4" "$work" "http://127.0.0.1:$port" "$rounds" "$out/e4.txt"
