#!/bin/sh
# Counts every packet that a try-out sends, in a network of its own from which nothing gets out (R-569). Needs Linux and
# `sudo`. It takes nothing from outside. On a Mac `daemon/test/try/packets-mac.sh` does the same with the real sandbox.
set -eu
cd "$(dirname "$0")/../../.."
[ "$(uname -s)" = Linux ] || { echo "this needs Linux" >&2; exit 1; }
work=$(mktemp -d)
net="try-$$"
trap 'sudo rm -rf "$work" "/run/netns/$net"' EXIT
echo 'nameserver 198.51.100.53' >"$work/resolv.conf"
sudo env "PATH=$PATH" "TMPDIR=$work" "XINU_RESOLV=$work/resolv.conf" "XINU_IP=$(command -v ip)" "XINU_TRY_NET=$net" \
  unshare --net --mount sh -euc '
    mount --bind "$XINU_RESOLV" /etc/resolv.conf
    ip link set lo up
    ip netns add "$XINU_TRY_NET"
    there() { ip netns exec "$XINU_TRY_NET" "$@"; }
    there sysctl -q -w net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0 \
      net.ipv6.conf.default.router_solicitations=0 net.ipv6.conf.default.accept_dad=0
    there ip link set lo up
    there ip link add world type dummy
    there ip link set world up
    there ip addr add 198.51.100.1/24 dev world
    there ip -6 addr add 2001:db8:1::1/64 dev world nodad
    there ip route add default dev world
    there ip -6 route add default dev world
    # The system itself says a few words when a network comes up. Then it is still, and every packet is one of the program.
    sleep 5
    exec node --test --test-force-exit daemon/test/try/packets.test.ts'
