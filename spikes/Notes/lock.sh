#!/bin/bash
# lock.sh <folder for pictures>: makes the made-up note that is shown a locked one, at the window of Notes, since its dictionary
# has no way to do it. The password is made up here. Best effort: the pictures say where it stopped.
out="$1"
step() { perl -e 'alarm 25; exec @ARGV' osascript 2>&1 -e "$1"; }
ui() { step "tell application \"System Events\" to tell process \"Notes\"
set frontmost to true
$1
end tell"; }
look() { sleep 2; screencapture -x "$out/lock-$1.png"; echo "$1: $(ui 'set found to ""
repeat with w in windows
repeat with s in (sheets of w)
repeat with e in (UI elements of s)
try
set found to found & (role of e) & "=" & (name of e as text) & "; "
end try
end repeat
end repeat
end repeat
return found')"; }
pick() { ui 'click (first menu item of menu 1 of menu bar item "File" of menu bar 1 whose name starts with "Lock Note")'; }
# The sheets of a first start: its welcome, and the offer of iCloud, which is not taken.
for _ in 1 2 3; do
  ui 'click (first button of sheet 1 of window 1 whose name is "Continue" or name is "Cancel")' >/dev/null
  sleep 1
done
# press <name>: a button wherever it lies in the sheet; fields: how many places there are to type into.
press() { ui "repeat with e in (entire contents of sheet 1 of window 1)
try
if role of e is \"AXButton\" and name of e is \"$1\" then
click e
return \"pressed $1\"
end if
end try
end repeat
return \"no button $1\""; }
fields() { ui 'set n to 0
repeat with e in (entire contents of sheet 1 of window 1)
try
if role of e is "AXTextField" then set n to n + 1
end try
end repeat
return n as text'; }
look before; pick; look asked
press 'Create Password'; look password
count=$(fields); echo "fields to type into: $count"
case "$count" in [2-9]) ;; *) echo 'nobody asks for a password, so nothing is typed'; exit 0 ;; esac
ui 'keystroke "trial-pass-1"
keystroke tab
keystroke "trial-pass-1"
keystroke tab
keystroke "made up"'
look typed; ui 'key code 36'; look after
