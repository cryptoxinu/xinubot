#!/bin/sh
# Shows with the real library how `xinu-link` gets to a relay that has an address of each family, on a system that refuses
# connections over IPv6, as the sandbox on a Mac does (change 1184). Needs Linux, a C compiler and `sudo`: it makes a
# network of its own and takes nothing from outside but the two programs below. Run it again for a new version of either.
set -eu
cd "$(dirname "$0")/../.."
relay=$(sed -n 's/^ARG VERSION=//p' relay/Dockerfile)
library=$(sed -n 's/.*iroh-ffi.git", exact: "\([0-9.]*\)".*/\1/p' spikes/E22/link/Package.swift)
[ "$relay $library $(uname -sm)" = '1.7.0 2.0.0 Linux x86_64' ] || { echo "no digests here for relay $relay, library $library on $(uname -sm)" >&2; exit 1; }
work=$(mktemp -d)
trap 'sudo rm -rf "$work"' EXIT
mkdir "$work/relay" "$work/library" "$work/tmp"
curl -fsSL -o "$work/relay.tar.gz" \
  "https://github.com/n0-computer/iroh/releases/download/v$relay/iroh-relay-v$relay-x86_64-unknown-linux-musl.tar.gz"
# The library for Node, built by its makers from the same commit as the one for Swift that is pinned in `spikes/E22/link`.
curl -fsSL -o "$work/library.tgz" \
  "https://registry.npmjs.org/@number0/iroh-linux-x64-gnu/-/iroh-linux-x64-gnu-$library.tgz"
sha256sum -c - <<EOF
5bae9cb4a5cc08a727d2dc8cb1572908daf1311db60daff863b60cb021f53704  $work/relay.tar.gz
d78a0011f7094af74d2fcbf6f88f298ef40b8e64348c25340dbbcb5d61fda866  $work/library.tgz
EOF
tar -xzf "$work/relay.tar.gz" -C "$work/relay"
tar -xzf "$work/library.tgz" -C "$work/library"
cc -shared -fPIC -Wall -Werror -o "$work/refuse.so" relay/test/family/refuse.c
echo 'nameserver 127.0.0.1' >"$work/resolv.conf"
# A home of its own: one interface with an address of each family, and names that only the test answers.
sudo env "PATH=$PATH" "TMPDIR=$work/tmp" "XINU_RESOLV=$work/resolv.conf" "XINU_REFUSE=$work/refuse.so" \
  "XINU_RELAY=$(find "$work/relay" -type f -name iroh-relay)" \
  "XINU_IROH=$(find "$work/library" -type f -name '*.node')" \
  unshare --net --mount sh -euc '
    mount --bind "$XINU_RESOLV" /etc/resolv.conf
    sysctl -q -w net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0
    ip link set lo up
    ip link add home type dummy
    ip link set home up
    ip addr add 198.51.100.1/24 dev home
    ip addr add 198.51.100.9/24 dev home
    ip -6 addr add 2001:db8:1::1/64 dev home nodad
    ip -6 addr add 2001:db8:1::9/64 dev home nodad
    exec node --test --test-force-exit relay/test/family/family.test.ts'
