#!/bin/bash
# The small job of root in spike E14. launchd starts it for each connection to a socket that only one account may open.
# It takes one line, `open <secret>` or `close`, and does that with the one volume its own settings name.
set -u
[ $# -eq 0 ] || exit 64
VOLUME='' PLACE=''
. /etc/xb-e14.conf
IFS= read -r -t 5 -n 200 line || exit 65
field() { /usr/sbin/diskutil info -plist "$VOLUME" 2>/dev/null | /usr/bin/plutil -extract "$1" raw - 2>/dev/null; }
[ "$(field Encryption)" = true ] || { echo "missing"; exit 1; }
case $line in
  "open "*)
    # The secret goes on over a pipe from the shell itself, so it is in no argument.
    printf %s "${line#open }" | /usr/sbin/diskutil apfs unlockVolume "$VOLUME" -stdinpassphrase -nomount > /dev/null 2>&1
    [ "$(field Locked)" = false ] || { echo "locked"; exit 1; }
    /sbin/mount -t apfs -o nobrowse,nosuid,nodev,nofollow "/dev/$(field DeviceIdentifier)" "$PLACE" > /dev/null 2>&1
    ;;
  close)
    /usr/sbin/diskutil apfs lockVolume "$VOLUME" > /dev/null 2>&1
    [ "$(field Locked)" = true ] && echo "closed" || echo "busy"
    exit
    ;;
  *) exit 64 ;;
esac
case $(field MountPoint) in "$PLACE" | "/System/Volumes/Data$PLACE") echo "good $(/usr/bin/stat -f %d "$PLACE")" ;; *) echo "not mounted" ;; esac
