#!/bin/bash
# signed.sh: fetches the pinned program of Antigravity on a Mac runner and says who signed it. It is not started.
set -uo pipefail
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || { echo 'on a machine of GitHub only' >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
at=$(mktemp -d)
trap 'rm -rf "$at"' EXIT
node "$here/fetch.ts" "$at" || exit 1
for f in "$at"/darwin_*/*; do
  echo "== $(basename "$(dirname "$f")")"
  codesign -dv --verbose=2 "$f" 2>&1 | grep -E '^(Identifier|Authority|TeamIdentifier|Timestamp|CodeDirectory)'
  codesign --verify --strict "$f" && echo 'signature holds'
  codesign -d --entitlements - "$f" 2>/dev/null | grep '\[Key\]' || echo 'no entitlements'
done
exit 0
