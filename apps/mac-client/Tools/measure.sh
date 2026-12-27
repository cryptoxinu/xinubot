#!/bin/bash
# measure.sh <Xinu Bot.app> [settle seconds] [idle seconds]: starts the chat app and prints what rule 30 of lane L35 asks
# for: the time to the first look at what is kept, the memory, and what the idle app uses. 300 and 600 seconds unless told
# otherwise. Nobody may touch the app meanwhile. It judges nothing: these are the figures from which a limit is set.
# A debug build shows the talk that XINU_DEMO and XINU_PLACE name, with invented words and a daemon that is played.
# On a real Mac quit the app first and give the one in Applications. No word of a talk is read or printed. After five
# minutes without a touch the app locks itself: 60 and 200 seconds are about the open app, 300 and 600 about the locked one.
set -euo pipefail
app="${1:?usage: measure.sh <Xinu Bot.app> [settle seconds] [idle seconds]}"
settle="${2:-300}"
idle="${3:-600}"
work=$(mktemp -d)
pid=''
trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null || true; rm -rf "$work"' EXIT
swiftc -O "$(dirname "$0")/measure.swift" -o "$work/measure"
if [ -z "${XINU_DEMO:-}" ] && pgrep -x 'Xinu Bot' >/dev/null; then
  echo "measure: Xinu Bot runs already. Quit it first" >&2
  exit 1
fi
"$app/Contents/MacOS/Xinu Bot" >/dev/null 2>&1 &
pid=$!
echo "== ${XINU_DEMO:-the app as it is} ${XINU_PLACE:-}"
"$work/measure" "$pid" "$settle" "$idle" >"$work/used"
# The system hands its log out late, so it is read at the end.
look=$(log show --last "$(((settle + idle) / 60 + 2))m" --style compact \
  --predicate "processID == $pid AND subsystem == \"xinu-bot\" AND category == \"first-look\"" |
  sed -n 's/.*first look after \([0-9]*\) ms.*/\1 ms/p')
echo "first look: ${look:-none, since nothing is kept here or no Mac is paired}"
cat "$work/used"
