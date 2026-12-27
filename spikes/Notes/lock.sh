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
# What lies in the sheet, however deep, with the name and the place of each part.
parts() { ui 'set found to ""
repeat with e in (entire contents of sheet 1 of window 1)
try
set p to position of e
set z to size of e
set found to found & (role of e) & " [" & (description of e) & "] at " & ((item 1 of p) + (item 1 of z) div 2) & "," & ((item 2 of p) + (item 2 of z) div 2) & linefeed
end try
end repeat
return found'; }
# A click of the mouse at a place of the picture, for a button that tells no name.
mouse() { perl -e 'alarm 25; exec @ARGV' osascript -l JavaScript -e "ObjC.import('CoreGraphics');
for (const kind of [5, 1, 2]) { \$.CGEventPost(0, \$.CGEventCreateMouseEvent(null, kind, { x: $1, y: $2 }, 0)); delay(0.2) }
'clicked at $1,$2'" 2>&1; }
# "Create Password" is the lowest button of the sheet, in its lower half; the close button is never taken for it.
place() { parts | sed -n 's/^AXButton .* at \([0-9]*\),\([0-9]*\)$/\2 \1/p' | sort -n | awk '$1 > 500' | tail -1; }
look before; pick; look asked
parts
read -r y x <<<"$(place)"
mouse "${x:-512}" "${y:-626}"; look password
# "About Creating a Password": Return is its "Continue".
ui 'key code 36'; look continued
ui 'keystroke "trial-pass-1"
keystroke tab
keystroke "trial-pass-1"
keystroke tab
keystroke "made up"'
look typed; ui 'key code 36'; look after
echo "the menu now: $(ui 'get name of every menu item of menu 1 of menu bar item "File" of menu bar 1 whose name contains "Lock"')"
# With the password there, the note itself may still have to be locked, and the password be typed once more.
if ui 'return (exists (first menu item of menu 1 of menu bar item "File" of menu bar 1 whose name is "Lock Note")) as text' | grep -q true; then
  pick; look again
  if ui 'return (exists sheet 1 of window 1) as text' | grep -q true; then ui 'keystroke "trial-pass-1"'; ui 'key code 36'; look last; fi
fi
