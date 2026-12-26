#!/bin/sh
# Proves with the real library and our real relay that whoever runs the relay can read nothing and put nothing in
# anybody's place (R-357, SEC-349, ST-227, ST-230). Needs a Mac with Swift. What it records it holds in memory only.
set -eu
cd "$(dirname "$0")/../.."
# The version of `relay/Dockerfile`, for a Mac.
version=$(sed -n 's/^ARG VERSION=//p' relay/Dockerfile)
case "$version $(uname -m)" in
  '1.7.0 arm64') arch=aarch64; sum=6e9931ffbbcf697541bbe8ec5ce2c94e466256094a3bf655ede0b9eadb28c2ed ;;
  '1.7.0 x86_64') arch=x86_64; sum=f259d2ea088c4c8fc73a5b107ecba505fdb23edfa2899b91f1d69fcf135be7d8 ;;
  *) echo "no digest here for relay $version on $(uname -m)" >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL -o "$work/relay.tar.gz" \
  "https://github.com/n0-computer/iroh/releases/download/v$version/iroh-relay-v$version-$arch-apple-darwin.tar.gz"
echo "$sum  $work/relay.tar.gz" | shasum -a 256 -c -
mkdir "$work/relay"
tar -xzf "$work/relay.tar.gz" -C "$work/relay"
swift build -c release --package-path spikes/E22/link --scratch-path "$work/build"
XINU_RELAY=$(find "$work/relay" -type f -name iroh-relay)
XINU_XLINK="$work/build/release/xlink"
export XINU_RELAY XINU_XLINK
[ -x "$XINU_RELAY" ] && [ -x "$XINU_XLINK" ]
cd daemon
node --test test/link/sealed.test.ts
