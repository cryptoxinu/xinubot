#!/bin/sh
# As root, inside the bot's Mac: puts our helper in place and points the system's proxy at it (L60, rules 7, 8 and 23).
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] || exit 1
here=$(cd "$(dirname "$0")" && pwd)
home=/usr/local/libexec
job=/Library/LaunchDaemons/xinu.guest.plist

install -d -o root -g wheel -m 755 /usr/local "$home"
install -o root -g wheel -m 755 "$here/xinu-guest" "$home/.xinu-guest.new"
mv -f "$home/.xinu-guest.new" "$home/xinu-guest"
install -o root -g wheel -m 644 "$here/xinu.guest.plist" "$job"

# It is always on, and the host sets its clock. macOS inside is not updated.
pmset -a sleep 0 displaysleep 0 disksleep 0
systemsetup -setusingnetworktime off > /dev/null
for key in AutomaticCheckEnabled AutomaticDownload AutomaticallyInstallMacOSUpdates CriticalUpdateInstall ConfigDataInstall; do
  defaults write /Library/Preferences/com.apple.SoftwareUpdate "$key" -bool false
done

# The card leads nowhere. It has a fixed address from the range kept for documents (RFC 5737) and is its own router, only so
# that macOS calls itself connected and lets apps ask the proxy.
card=$(networksetup -listallhardwareports | awk '/^Device: en/ { print $2 }' | while read -r one; do
  if ifconfig "$one" 2> /dev/null | grep -q 'status: active'; then echo "$one"; break; fi
done)
[ -n "$card" ] || { echo "This Mac has no network card."; exit 1; }
service=$(networksetup -listnetworkserviceorder | grep -B1 "Device: $card)" | head -1 | sed 's/^([0-9*]*) //')
if [ -z "$service" ]; then
  service=Xinu
  networksetup -createnetworkservice "$service" "$card"
fi
networksetup -setmanual "$service" 192.0.2.2 255.255.255.0 192.0.2.2
networksetup -setv6off "$service"
networksetup -setdnsservers "$service" Empty
networksetup -setwebproxy "$service" 127.0.0.1 3128
networksetup -setsecurewebproxy "$service" 127.0.0.1 3128
networksetup -setproxybypassdomains "$service" localhost 127.0.0.1

# The host shuts this Mac down as soon as the helper speaks, so it comes last.
sync
echo "Done. This Mac shuts down now."
launchctl bootout system/xinu.guest 2> /dev/null || true
launchctl bootstrap system "$job"
