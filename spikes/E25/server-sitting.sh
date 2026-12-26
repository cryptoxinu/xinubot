#!/bin/zsh
# E25 at the server, part 2: ONLY in the sitting with the owner, who looks at the screen. macOS may ask its question "Local
# Network" once. The child sits in the profile of the house, asks the group of Bonjour at most every 15 seconds what speaks
# Matter, as E24 did, and says only whether it heard anything. No device is written to and nothing starts by itself later.
#   server-sitting.sh first      with the owner at the screen: which app does the question name, and with which words?
#   server-sitting.sh again      later: no question may appear now, and it hears at once (locked, lid closed, after a restart)
#   server-sitting.sh end        takes everything of the trial away
set -eu
umask 077
lab=~/xinu-lab
cd "${0:A:h}"
[[ "$PWD" == "${lab:A}"/* ]] || { echo "the kit has to lie in ~/xinu-lab"; exit 2 }
what="${1:?first, again or end}"
mkdir "$lab/.lock" 2>/dev/null || { echo "somebody else has the lab"; exit 3 }
trap 'rm -f "$lab/.lock/who"; rmdir "$lab/.lock"' EXIT
print "E25 sitting $what $(date '+%F %T')" > "$lab/.lock/who"
source "$lab/env.sh"
app="$PWD/E25Host.app"
if [[ "$what" == end ]]; then
  pgrep -f "$app/Contents/MacOS/E25Host" && { echo "it still runs"; exit 4 }
  rm -rf house marks said.txt E25Host.app
  echo "taken away. The entry E25Host in System Settings, Privacy & Security, Local Network, is the owner's to switch off."
  exit 0
fi
codesign --verify --strict "$app"
# macOS remembers its answer for a signature. One that is made for this copy alone says nothing about an update.
codesign -dvv "$app" 2>&1 | grep -q '^TeamIdentifier=not set' && echo "E25 NOTE: signed for this copy only, so what an update does stays open"
node=$(node -p 'require("fs").realpathSync(process.execPath)')
mkdir -p house
real="${PWD:A}"
sed -e "s|@NODE@|$node|g" -e "s|@DIR@|$real/house|g" -e "s|@LISTEN@|$real/listen.mjs|g" house.sb > house/profile.sb
sandbox-exec -f house/profile.sb "$node" -e 0 2>/dev/null || { echo "node does not start in the profile here"; exit 5 }
rm -f said.txt
seconds=60; [[ "$what" == first ]] && seconds=180
# Through launchd and not from this shell: what a shell over SSH starts is asked nothing, and would prove nothing.
open -g -n "$app" --args "$real/said.txt" kept /usr/bin/sandbox-exec -f "$real/house/profile.sb" "$node" "$real/listen.mjs" "$seconds"
for i in {1..200}; do [[ -f said.txt ]] && grep -q 'the child ended' said.txt && break; sleep 1; done
echo "E25 $what, screen locked: $(ioreg -n Root -d1 -a 2>/dev/null | grep -A1 CGSSessionScreenIsLocked | grep -q true && echo yes || echo no)"
cat said.txt
