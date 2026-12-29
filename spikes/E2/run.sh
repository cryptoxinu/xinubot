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
names="$at/names"; : > "$names"; chmod 666 "$names"
grep nameserver /etc/resolv.conf
sudo unshare --net bash -c '
  ip link set lo up
  "$1" "$2/names.mjs" "$3" 53 & names=$!
  shift 3
  sleep 1; getent hosts this-is-the-control.example # has to stand in the list below, or the list says nothing
  sudo -u "$0" env "$@"; end=$?
  kill $names; exit $end' "$(id -un)" "$(command -v node)" "$here" "$names" \
  PATH="$PATH" GITHUB_ACTIONS=true ONLY="${ONLY:-}" TMPDIR="$at" LOOK="${LOOK:-look.ts}" node "$here/${LOOK:-look.ts}" "$program" "$out"
echo "host names it looked up by itself:"; sort "$names" | uniq -c
