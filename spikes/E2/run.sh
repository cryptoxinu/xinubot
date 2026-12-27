#!/bin/bash
# run.sh <folder for the result>: the whole look at Antigravity, on a Linux runner. The program is fetched first; then it runs
# in a network of its own that has the loopback and nothing else, so it can reach nobody, whatever it asks for.
set -euo pipefail
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || { echo 'on a machine of GitHub only' >&2; exit 1; }
out="${1:?usage: run.sh <folder>}"
here="$(cd "$(dirname "$0")" && pwd)"
at=$(mktemp -d)
trap 'rm -rf "$at"' EXIT
node "$here/fetch.ts" "$at"
program=$(find "$at/linux_amd64" -type f -size +1M | head -1)
chmod +x "$program"
sudo unshare --net bash -c 'ip link set lo up; exec sudo -u "$0" env "$@"' "$(id -un)" \
  PATH="$PATH" GITHUB_ACTIONS=true ONLY="${ONLY:-}" TMPDIR="$at" node "$here/look.ts" "$program" "$out"
