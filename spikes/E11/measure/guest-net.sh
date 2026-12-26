#!/bin/zsh
# guest-net.sh on|off: in the guest, as root. Gives the card that leads nowhere a fixed address from the range kept for
# documents (RFC 5737) and names the relay as the system's proxy, so that Mac apps ask the relay and nothing else.
export PATH=$PATH:/usr/sbin
card=$(networksetup -listallhardwareports | awk '/^Device: en/{print $2}' | while read d; do ifconfig $d 2>/dev/null | grep -q 'status: active' && print $d; done | head -1)
[ -n "$card" ] || { print "no active card"; networksetup -listallhardwareports; exit 1; }
service=$(networksetup -listnetworkserviceorder | grep -B1 "Device: $card)" | head -1 | sed 's/^([0-9*]*) //')
[ -n "$service" ] || { service=Xinu; networksetup -createnetworkservice $service $card; }
print "card $card, service $service"
if [ $1 = off ]; then networksetup -setwebproxystate "$service" off; networksetup -setsecurewebproxystate "$service" off; exit; fi
networksetup -setmanual "$service" 192.0.2.2 255.255.255.0 192.0.2.2  # a router that is itself: macOS calls a network with a silent router unreachable
networksetup -setv6off "$service"
networksetup -setdnsservers "$service" Empty
networksetup -setwebproxy "$service" 127.0.0.1 3128
networksetup -setsecurewebproxy "$service" 127.0.0.1 3128
networksetup -setproxybypassdomains "$service" localhost 127.0.0.1
sleep 6; scutil --proxy; scutil --nwi | head -20; ifconfig $card | grep -E 'inet|status'
