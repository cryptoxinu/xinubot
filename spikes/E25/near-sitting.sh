#!/bin/zsh
# The three proofs without which `xinu-near` stays off (R-631), at the server, ONLY in the sitting with the owner, who looks at
# the screen. It comes after `server-sitting.sh first`, when the owner has allowed "Local Network" for E25Host, and before
# `server-sitting.sh end`.
#   near-sitting.sh <address> <port>     of one device in the home that answers TCP over IPv4 there, and is not the router
# A connection to that device is opened and closed again, and nothing is said on it. Neither the address nor the port is
# written down. The last lines are yes, no or "not known" for each of the three. Exit: 0 when all of them say yes.
set -eu
umask 077
lab=~/xinu-lab
cd "${0:A:h}"
[[ "$PWD" == "${lab:A}"/* ]] || { echo "the kit has to lie in ~/xinu-lab"; exit 2 }
address="${1:?the address of a device}" port="${2:?its port}"
[[ "$port" == <1-65535> ]] || { echo "that is no port"; exit 2 }
[[ -f near.sb ]] || { echo "this kit has no profile of xinu-near: Xinu Host's half has to be in the build it comes from"; exit 2 }
[[ -t 0 ]] || { echo "somebody has to answer at the keyboard"; exit 2 }
mkdir "$lab/.lock" 2>/dev/null || { echo "somebody else has the lab"; exit 3 }
trap 'rm -f "$lab/.lock/who" near-said.txt near-filled.sb; rmdir "$lab/.lock"' EXIT
print "E25 near sitting $(date '+%F %T')" > "$lab/.lock/who"
source "$lab/env.sh"
real="${PWD:A}"
app="$real/E25Host.app"
codesign --verify --strict "$app"
node=$(node -p 'require("fs").realpathSync(process.execPath)')
sed -e "s|@NODE@|$node|g" -e "s|@TRIES@|$real/near-tries.mjs|g" -e "s|@PORT@|$port|g" near.sb > near-filled.sb
sandbox-exec -f near-filled.sb "$node" -e 0 2>/dev/null || { echo "node does not start in the profile here"; exit 5 }
rm -f near-said.txt
# What this Mac says of its addresses outside of the profile, as one word that tells none of them.
list=$(node near-tries.mjs list)
echo "Look at the screen now."
# Through launchd and not from this shell: what a shell over SSH starts is asked nothing, and would prove nothing.
open -g -n "$app" --args "$real/near-said.txt" kept /usr/bin/sandbox-exec -f "$real/near-filled.sb" "$node" "$real/near-tries.mjs" "$address" "$port" "$list"
for i in {1..180}; do grep -qs 'the child ended' near-said.txt && break; sleep 1; done
read -r "seen?Did macOS ask anything on the screen? (yes/no) "

node - "$seen" near-said.txt <<'JS'
const [, , seen, file] = process.argv;
const said = require('node:fs').readFileSync(file, 'utf8').split('\n');
// One that fell after it had said its line has not shown everything.
const line = said.some((l) => l.includes('the child ended with 0')) ? said.find((l) => l.startsWith('{"near"')) : undefined;
const say = (n, what, answer, why = '') => console.log(`${n}. ${what}: ${answer}${why === '' ? '' : ` (${why})`}`);
const word = (is) => (is ? 'yes' : 'no');
if (line === undefined) {
  for (const n of [1, 2, 3]) say(n, 'the tries did not end', 'not known');
  process.exit(1);
}
const s = JSON.parse(line);
const isThere = s.device === 'ok' && s.isMeantForAnother;
const open = Object.keys(s.notRefused);
const asked = { yes: true, no: false }[seen.trim().toLowerCase()];
// Without an answer of the device macOS may have refused it without a word, so silence on the screen proves nothing.
const one = asked === undefined || (!asked && !isThere) ? 'not known' : word(!asked);
const two = !isThere ? 'not known' : word(open.length === 0);
const three = word(s.seesAll);
say(1, 'macOS asks nothing a second time', one, isThere ? '' : `the device: ${s.isMeantForAnother ? s.device : 'is this Mac'}`);
say(2, 'the profile lets it reach the one port and nothing else', two, open.join(', '));
say(3, 'it sees every IPv4 address of this Mac inside the profile, as outside of it', three);
process.exit([one, two, three].every((x) => x === 'yes') ? 0 : 1);
JS
