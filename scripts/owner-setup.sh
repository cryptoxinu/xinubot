#!/bin/bash
# owner-setup.sh <commit> [renew|move|models] <owner/name>, or <commit> finish <owner/name> <tag>: starts tools/src/owner-setup
# as it was at that commit, for the person whose accounts at Apple and GitHub are used. It is read from the same commit, so
# that what runs is what was audited, whatever the folder holds today:
#
#   bash <(git show <commit>:scripts/owner-setup.sh) <commit> <owner/name>
#
# It looks for the Node of this repository by itself: the one of the login shell may be too old to run the program.
set -euo pipefail
stop() {
  echo "It did not start: $1" >&2
  exit 1
}
[ $# -ge 2 ] || stop 'the line is not whole. Copy all of it.'
repo=$(git rev-parse --show-toplevel 2>/dev/null) || stop 'this is not the folder of Xinu Bot. Copy the whole line.'
commit=$(git -C "$repo" rev-parse --verify --quiet "$1^{commit}") || stop "this folder does not know the version $1."
shift
wanted=$(git -C "$repo" show "$commit:.node-version")
wanted=${wanted#v}

# The same first number, and not an older one.
fits() {
  local have
  have=$("$1" --version 2>/dev/null) || return 1
  have=${have#v}
  [ "${have%%.*}" = "${wanted%%.*}" ] && [ "$(printf '%s\n%s\n' "$wanted" "$have" | sort -V | head -n 1)" = "$wanted" ]
}
major=${wanted%%.*}
node=''
for one in "$HOME/.nvm/versions/node/v$wanted/bin/node" "/opt/homebrew/opt/node@$major/bin/node" \
  "/usr/local/opt/node@$major/bin/node" /opt/homebrew/opt/node/bin/node /usr/local/opt/node/bin/node; do
  if [ -x "$one" ] && fits "$one"; then
    node=$one
    break
  fi
done
[ -n "$node" ] || stop "Node $wanted is not on this Mac. Nothing was done; tell us, and we put it there."

# Two windows would work in one folder, and the first to end takes it away from the other. The lock ends with the last
# program that holds it, so a crash leaves none.
if [ -x /usr/bin/lockf ] && [ -d "$HOME/Library" ]; then
  exec 9<"$HOME/Library"
  held=0
  /usr/bin/lockf -s -t 0 9 || held=$?
  # EX_TEMPFAIL: another one holds it.
  [ "$held" -ne 75 ] || stop 'it runs in another window already. Go on there.'
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -C "$repo" archive "$commit" tools/package.json tools/src/owner-setup | tar -x -C "$work"
awake=()
[ -x /usr/bin/caffeinate ] && awake=(/usr/bin/caffeinate -i)
cd "$work"
env -u NODE_OPTIONS -u NODE_PATH -u GH_REPO -u GH_HOST ${awake[@]+"${awake[@]}"} \
  "$node" tools/src/owner-setup/main.ts "$@"
