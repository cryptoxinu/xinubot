#!/bin/zsh
# place.sh <disk image of a guest that is off>: puts the guest's end of the link into its Data volume from outside, without
# a click and without a password. launchd wants a launch file that root owns; this account cannot make one, but a file
# keeps its owner when it is written into and renamed, so old log files of the guest's root serve.
set -eu
cd ${0:A:h}; mkdir -p mnt
hdiutil attach -nomount -noverify $1 > place.dev 2>/dev/null
whole=$(awk 'NR==1{print $1}' place.dev)
trap 'diskutil unmount $PWD/mnt >/dev/null 2>&1; hdiutil detach $whole >/dev/null 2>&1; rmdir mnt' EXIT
data=$(for d in $(awk '/41504653-/{print $1}' place.dev); do if diskutil info $d | grep -qE 'Volume Name: +Data$'; then print $d; fi; done)
[[ $data == /dev/disk<->s<-> ]]
mount_apfs -o rw,nobrowse,noowners $data $PWD/mnt
v=mnt/private/var/log d=mnt/Library/LaunchDaemons b=mnt/usr/local/bin
mkdir -p $b $d
i=0; donors=($v/fsck_hfs.log $v/fsck_apfs.log $v/fsck_apfs_error.log $v/wifi.log)
for f in e11guest egress.sh guest-load.sh; do i=$((i + 1)); cat seed/$f > $donors[i]; mv $donors[i] $b/$f; chmod 755 $b/$f; done
cat > $donors[4] <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>e11.guest</string>
<key>ProgramArguments</key><array><string>/usr/local/bin/e11guest</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>/var/log/e11.log</string><key>StandardErrorPath</key><string>/var/log/e11.log</string></dict></plist>
P
mv $donors[4] $d/e11.guest.plist; chmod 644 $d/e11.guest.plist
ls -la $b $d
