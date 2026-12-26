#!/bin/sh
# Runs once in the guest, as root, from the read-only disk: puts the spike's end of the link in place.
set -e
here=$(cd "$(dirname "$0")" && pwd)
install -d /usr/local/bin
install -m 755 "$here/e11guest" "$here/egress.sh" "$here/guest-load.sh" /usr/local/bin/
cat > /Library/LaunchDaemons/e11.guest.plist <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>e11.guest</string>
<key>ProgramArguments</key><array><string>/usr/local/bin/e11guest</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>
P
launchctl bootstrap system /Library/LaunchDaemons/e11.guest.plist
pmset -a sleep 0 displaysleep 0
echo installed
