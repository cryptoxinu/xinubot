#!/bin/bash
# near-on-mac.sh <unsigned app> <command> [argument...]: runs a command, the tests `NearProgramTests`, with what they need:
#   XINU_NEAR_APP     a copy of the app in which every signature is whole, though it is nobody's
#   XINU_NEAR_DEVICE  "<interface> <address> <port>" of a machine in the network of this one that answers over HTTP
# `xinu-near` reaches no address of this Mac, by its profile and by itself, and a job of GitHub has no second machine. So the
# packet filter takes what goes to an address that nobody has here, and hands it to a small server on this machine. Neither
# the program nor its profile knows of it, and nothing of either is another than in the app.
# It changes the packet filter, so it runs on one of GitHub's own machines only, which is gone after the job.
set -euo pipefail
app="${1:?usage: near-on-mac.sh <unsigned app> <command> [argument...]}"
shift
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "near-on-mac: only on a machine of GitHub's" >&2
  exit 1
fi
here="$(cd "$(dirname "$0")/.." && pwd)"
work=$(mktemp -d)
server=''
# macOS asks for the rules below this name by its own `/etc/pf.conf`, so that file stays as it is.
ANCHOR=com.apple/xinu-near
tidy() {
  sudo pfctl -q -a "$ANCHOR" -F all 2>/dev/null || true
  [ -z "$server" ] || kill "$server" 2>/dev/null || true
  rm -rf "$work"
}
trap tidy EXIT

ditto "$app" "$work/Xinu Host.app"
HERE="$here" APP="$work/Xinu Host.app" node --input-type=module -e '
  const { signApp, TRIAL } = await import(process.env.HERE + "/tools/src/host-app.ts");
  signApp(process.env.APP, { ...TRIAL, certificate: "-" });
'

PORT=8571
SERVER_PORT=8572
node -e '
  require("node:http").createServer((q, a) => {
    a.setHeader("content-type", "text/plain");
    a.end("the lamp is on");
  }).listen(Number(process.argv[1]), "127.0.0.1");
' "$SERVER_PORT" &
server=$!

# The highest address of the network that nobody answers at.
on=$(route -n get default | awk '$1 == "interface:" { print $2 }')
address=''
while read -r one; do
  if ! ping -c 1 -t 1 "$one" >/dev/null 2>&1; then
    address=$one
    break
  fi
done < <(node -e '
  const on = require("node:os").networkInterfaces()[process.argv[1]].find((a) => a.family === "IPv4");
  const number = (text) => text.split(".").reduce((all, part) => all * 256 + Number(part), 0);
  const size = 2 ** (32 - Number(on.cidr.split("/")[1]));
  const last = Math.floor(number(on.address) / size) * size + size - 2;
  for (let n = last; n > last - Math.min(20, size - 2); n--)
    if (n !== number(on.address)) console.log([24, 16, 8, 0].map((by) => Math.floor(n / 2 ** by) % 256).join("."));
' "$on")
[ -n "$address" ] || { echo "near-on-mac: the network has no address left" >&2; exit 1; }

sudo pfctl -s nat 2>/dev/null | grep -q 'com.apple/\*' || sudo pfctl -q -f /etc/pf.conf 2>/dev/null || true
sudo pfctl -q -a "$ANCHOR" -f - <<RULES
rdr pass on lo0 inet proto tcp from any to $address port $PORT -> 127.0.0.1 port $SERVER_PORT
pass out quick on $on route-to (lo0 127.0.0.1) inet proto tcp from any to $address port $PORT keep state
RULES
sudo pfctl -q -E 2>/dev/null || true
said=$(curl --silent --show-error --max-time 10 --retry 5 --retry-connrefused "http://$address:$PORT/") || {
  echo "near-on-mac: the second machine does not answer" >&2
  sudo pfctl -a "$ANCHOR" -s nat >&2 || true
  sudo pfctl -a "$ANCHOR" -s rules >&2 || true
  exit 1
}
[ "$said" = 'the lamp is on' ] || { echo "near-on-mac: another one answers" >&2; exit 1; }

# `xcodebuild` passes on to the tests what begins with TEST_RUNNER_.
export XINU_NEAR_APP="$work/Xinu Host.app" XINU_NEAR_DEVICE="$on $address $PORT"
export TEST_RUNNER_XINU_NEAR_APP="$XINU_NEAR_APP" TEST_RUNNER_XINU_NEAR_DEVICE="$XINU_NEAR_DEVICE"
"$@"
