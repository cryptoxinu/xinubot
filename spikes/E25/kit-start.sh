#!/bin/zsh
# The cost at rest of the house process at the server. See README.md.
#   start.sh             40 simulated devices, the standard times
#   start.sh --short     3 devices, a few seconds each: only whether the kit runs here
#   start.sh ... --open  the same without the sandbox profile
# It ends by itself: when macOS reports short memory (looked at every second), after LIMIT seconds, or when its shell goes away.
# However it ends, its programs and its working folder are gone and the lab is free again.
# Exit: 0 measured, 2 wrong place or word, 3 the lab is taken, 4 short memory, 5 took too long, 6 not wholly cleaned up.
set -u
setopt no_bg_nice
umask 077
here="${0:A:h}"
lab=~/xinu-lab
LIMIT=1200
[[ "$here" == "${lab:A}"/* ]] || { echo "the kit has to lie in ~/xinu-lab"; exit 2 }
given=(--nodes 40 --still 60 --busy 60 --asleep 150) profile=(--sandbox)
for word in "$@"; do case "$word" in
  --short) given=(--nodes 3 --still 5 --busy 5 --asleep 5);;
  --open) profile=();;
  *) echo "unknown: $word"; exit 2;;
esac; done
level() { sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null || echo unknown }

mkdir "$lab/.lock" 2>/dev/null || { echo "somebody else has the lab"; exit 3 }
pid=0
ours() { pgrep -U "$UID" -f "$here/(cost|xinu-house)\.mjs" }
clean() {
  local code=$?
  trap '' INT TERM HUP PIPE
  # SIGKILL, since the house may stand still at this moment. More than once: one may be just starting the other.
  for i in {1..50}; do
    pkill -KILL -U "$UID" -f "$here/(cost|xinu-house)\.mjs"
    ours > /dev/null || break
    sleep 0.1
  done
  rm -rf "$here/work"
  rm -f "$lab/.lock/who"
  rmdir "$lab/.lock"
  if ours > /dev/null || [[ -e "$here/work" || -e "$lab/.lock" ]]; then echo "E25 NOT CLEAN: look at $here and at pgrep -f $here"; code=6
  else echo "E25 clean: no process and no file left"; fi
  exit $code
}
trap clean EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP PIPE
print "E25 cost $(date '+%F %T')" > "$lab/.lock/who"
source "$lab/env.sh"
(cd "$here" && shasum -a 256 -c SHA256SUMS > /dev/null) || { echo "a file of the kit is not the one that was built"; exit 2 }
(( $(node -p 'process.versions.node.split(".")[0]') >= 26 )) || { echo "it needs Node 26, here is $(node -v)"; exit 2 }
now=$(level)
[[ "$now" == 1 ]] || { echo "E25 not started: memory pressure is $now and not 1"; exit 4 }
echo "E25 cost $(date '+%F %T'), $(node -v), load $(sysctl -n vm.loadavg), pressure $now, ${given[*]} ${profile[*]:-}"

# What it writes for itself lies here, and nowhere else.
rm -rf "$here/work"
mkdir "$here/work"
began=$SECONDS
TMPDIR="$here/work" nice -n 19 node "$here/cost.mjs" --program "$here/xinu-house.mjs" $given $profile &
pid=$!
while kill -0 $pid 2>/dev/null; do
  sleep 1
  now=$(level)
  [[ "$now" == 1 ]] || { echo "E25 STOPPED after $((SECONDS - began)) s: memory pressure is $now"; exit 4 }
  (( SECONDS - began < LIMIT )) || { echo "E25 STOPPED: not done after $LIMIT s"; exit 5 }
done
wait $pid
code=$?
echo "E25 ended with $code after $((SECONDS - began)) s"
exit $code
