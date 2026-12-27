#!/bin/bash
# trial.sh <folder for the result> [short]: may a sandboxed, signed app ask Apple's Notes something, and what does macOS ask? On a Mac of
# GitHub's alone, which is gone afterwards, with made-up notes. It never changes what macOS remembers about permissions: it
# reads that list, lets the question come up, and answers it at its own window. Where that does not work, it says so and goes on.
set -uo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo 'on a machine of GitHub only' >&2
  exit 1
fi
out="${1:?usage: trial.sh <folder> [short]}"
short="${2:-}" # leaves out what needs no second look: the ways that fail, and the five thousand notes
source "$(cd "$(dirname "$0")" && pwd)/parts.sh"

part 'the machine'
sw_vers; csrutil status; uname -m; id -un; stat -f 'at the screen: %Su' /dev/console
defaults read /System/Applications/Notes.app/Contents/Info CFBundleShortVersionString
part 'what macOS already allows here (read only)'
kept="$HOME/Library/Application Support/com.apple.TCC/TCC.db"
ls -la "$(dirname "$kept")" 2>&1 | tail -n +2
sqlite3 -readonly "$kept" "select client, auth_value, indirect_object_identifier from access where service='kTCCServiceAppleEvents'" 2>&1 | sort | uniq -c

part 'the app, in five ways'
xcrun swiftc -O -swift-version 5 "$here/main.swift" -o "$work/notes-trial" || exit 1
TARGETS='<key>com.apple.security.scripting-targets</key><dict><key>com.apple.Notes</key><array><string>com.apple.Notes.openlocation</string></array></dict>'
build bare ''
build automation "$EVENTS"
build targets "$EVENTS$TARGETS"
build exceptiononly "$EXCEPTION"
build both "$EVENTS$EXCEPTION"
build refused "$EVENTS$EXCEPTION"
echo "access groups that Notes offers:"; sdef /System/Applications/Notes.app | grep access-group

part 'with Notes not running'
pkill -x Notes; ask 30 both permission
part 'Notes is started'
open -g -a Notes; sleep 15; pgrep -lx Notes; screencapture -x "$out/notes-first.png" 2>&1
question
# The welcome of a first start stands before everything else.
osascript -e 'tell application "System Events" to tell process "Notes" to click (first button of sheet 1 of window 1 whose name is "Continue")' 2>&1
osascript -e 'tell application "System Events" to tell process "Notes" to click (first button of window 1 whose name is "Continue")' 2>&1
sleep 2; screencapture -x "$out/notes-second.png" 2>&1
part 'way: targets, allowed at the question'
build targetsyes "$EVENTS$TARGETS"
answered 'Allow' 60 targetsyes count
ask 30 targetsyes permission
ask 60 targetsyes look
if [ -z "$short" ]; then
for one in bare automation targets exceptiononly; do
  part "way: $one"
  ask 30 "$one" permission
  answered 'Don' 45 "$one" count
done
part 'way: refused at the question, then asked again'
answered 'Don' 60 refused count
ask 30 refused count
ask 30 refused permission
fi
part 'way: both, allowed at the question'
answered 'Allow' 60 both count
answered 'OK' 45 both count
ask 30 both permission
part 'folders and notes'
ask 120 both look
ask 120 both make 'Trial note'
ask 120 both look
ask 120 both ids
ask 180 both exact
ask 180 both places
part 'a new version of the app with the same signer: is it asked again?'
build both "$EVENTS$EXCEPTION" true 2
ask 45 both permission; answered 'Allow' 45 both count
ask 60 both make 'Lock me'
ask 60 both show 'Lock me'
bash "$here/lock.sh" "$out" 2>&1 | sed 's/^/  [lock] /'
part 'a locked note, if there is one'
ask 120 both read 'Lock me'
part 'after Notes was ended and started again'
screencapture -x "$out/lock-before-end.png" 2>&1
id=$(cat "$work"/said-* | sed -n 's/^a new note: [0-9]* ms: \(x-coredata[^ ]*\) .*/\1/p' | head -1)
pkill -x Notes; sleep 5; open -g -a Notes; sleep 8
ask 120 both still "$id"
echo 'the locked note, closed:'; ask 120 both read 'Lock me'
ask 60 both show 'Lock me'; sleep 2; screencapture -x "$out/lock-closed.png" 2>&1
ask 60 both look
if [ -z "$short" ]; then
part 'five thousand notes'
ask 1500 both seed 5000
ask 900 both time
part 'the same after a new start of Notes'
pkill -x Notes; sleep 3; open -g -a Notes; sleep 8
ask 900 both time
fi
part 'what macOS kept, and what the sandbox refused'
sqlite3 -readonly "$kept" "select client, auth_value, indirect_object_identifier from access where service='kTCCServiceAppleEvents' and client like 'dev.example.%'" 2>&1
log show --last 45m --style compact --predicate 'sender == "Sandbox" and eventMessage contains "notes-trial"' 2>/dev/null | grep -o 'deny.*' | sort | uniq -c | sort -rn | head -20
part 'end'
