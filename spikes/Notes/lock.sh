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
look before; pick; look asked
ui 'keystroke "trial-pass-1"
keystroke tab
keystroke "trial-pass-1"
keystroke tab
keystroke "made up"'
look typed; ui 'key code 36'; look after
