#!/bin/bash
# lock.sh: makes one made-up note a locked one, at the window of Notes, since its dictionary has no way to do it. Best effort.
out="$1"
step() { perl -e 'alarm 40; exec @ARGV' osascript 2>&1 -e "$1"; }
echo "menus of File: $(step 'tell application "System Events" to tell process "Notes" to return (name of menu items of menu 1 of menu bar item "File" of menu bar 1) as text')"
echo "press: $(step 'tell application "System Events" to tell process "Notes"
set frontmost to true
click (first menu item of menu 1 of menu bar item "File" of menu bar 1 whose name starts with "Lock Note")
end tell')"
sleep 4
screencapture -x "$out/lock-1.png"
echo "what stands there: $(step 'tell application "System Events" to tell process "Notes"
set AppleScript'"'"'s text item delimiters to ", "
set found to {}
repeat with w in windows
repeat with e in entire contents of w
try
if class of e is in {button, text field, static text, checkbox, radio button} then set end of found to (class of e as text) & ":" & (name of e as text)
end try
end repeat
end repeat
return found as text
end tell' | cut -c1-2500)"
