#!/bin/bash
# release-check.sh <files of the release> <evidence> <tag> <commit> <owner/name> [--before-trials]: may this release be
# offered? It prints one line for each requirement of lane L33, rule 19, and ends with 0 only when every one passes: 1 when a
# line says FAIL or NOT PROVEN, 2 when it was asked wrongly. It runs from a checkout of the tag after `pnpm install`. With
# --before-trials it also ends with 0 when nothing but the two records of the owner is missing: the release then waits.
#
# It asks no network and no account, and it signs and publishes nothing. What it cannot see by itself stands in the folder
# <evidence>, one file for each requirement: evals/update/release-evidence.ts says what each has to hold,
# evidence-mac.ts and evidence-asked.ts beside it make them, and docs/operations/drills.md says what is tried by hand.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
wanted="v$(cat "$root/.node-version")"
if [ "$(node --version 2>/dev/null || true)" != "$wanted" ]; then
  echo "release-check: this needs Node $wanted" >&2
  exit 2
fi
# A failure can include text from a signed file. The result code is enough for a public run.
if [ -n "${GITHUB_ACTIONS:-}" ]; then exec >/dev/null 2>&1; fi
# It needs no login, so it gets none.
exec env -u GH_TOKEN -u GITHUB_TOKEN node "$root/evals/update/release-evidence.ts" "$@"
