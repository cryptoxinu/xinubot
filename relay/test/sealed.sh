#!/bin/sh
# Proves with the real library and our real relay that whoever runs the relay can read nothing and put nothing in
# anybody's place (R-357, SEC-349, ST-227, ST-230). Needs a Mac with Swift. What it records it holds in memory only.
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
XINU_RELAY=$(sh relay/test/stock.sh "$work")
swift build -c release --package-path spikes/E22/link --scratch-path "$work/build"
XINU_XLINK="$work/build/release/xlink"
export XINU_RELAY XINU_XLINK
[ -x "$XINU_RELAY" ] && [ -x "$XINU_XLINK" ]
cd daemon
node --test test/link/sealed.test.ts
