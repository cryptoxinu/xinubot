#!/bin/sh
# Counts on a Mac every packet that a try-out sends, in the real sandbox (R-569). `tcpdump` listens at every interface and
# names the process of each packet; what the system asks for a program is known by a name that nobody else uses. It needs
# `sudo` for the listener alone, changes nothing on the Mac, and takes about three minutes. What the listener heard holds the
# packets of every program of this Mac, so it is never kept: the count is all that is said.
set -eu
cd "$(dirname "$0")/../../.."
[ "$(uname -s)" = Darwin ] || { echo "this needs a Mac" >&2; exit 1; }
work=$(mktemp -d)
listener=''
over() {
  [ -z "$listener" ] || sudo kill "$listener" 2>/dev/null || true
  rm -rf "$work"
}
trap over EXIT
trap 'exit 1' INT TERM
sudo -v
: >"$work/heard"
sudo sh -c 'echo $$ >"$1"; exec tcpdump -i pktap,all -k NP -nn -l' sh "$work/pid" >"$work/heard" 2>"$work/said" &
n=0
until grep -q 'listening on' "$work/said"; do
  n=$((n + 1))
  [ "$n" -lt 50 ] || { cat "$work/said" >&2; exit 1; }
  sleep 0.2
done
listener=$(cat "$work/pid")
XINU_TRY_HEARD="$work/heard" node --test --test-force-exit daemon/test/try/packets.test.ts
