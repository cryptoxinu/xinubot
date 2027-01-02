#!/bin/zsh
# The part of E16 that needs the locked Mac and the owner's phone. Run it on that Mac, from this folder, when no other
# test runs there. It works in the signed-in session as a temporary job, opens no page but its own, and takes everything
# away at the end, also when it is stopped with Control-C.
#
#   owner-part.sh <address of this Mac that the phone reaches> [minutes of watching, 10]
#
# 1. alone, about 25 minutes: what each scene, viewer and start costs here (Q2, Q5, Q6)
# 2. with the phone, about 20 minutes: it says when to open which address, and when to look at the battery (Q3, Q4, Q7)
# The figures stand in ./e16-result at the end. They hold no address and no picture.
set -eu
[[ $# -ge 1 && -n "$1" && "$1" != *[^0-9.]* ]] || { echo "usage: owner-part.sh <address> [minutes]"; exit 2; }
here=${0:A:h}; address=$1; minutes=${2:-10}
[[ "$minutes" == <0-60> ]] || { echo "minutes: 0 to 60"; exit 2; }
node=$(command -v node) || { echo "node is not on the path"; exit 2; }
[[ -d "/Applications/Google Chrome.app" ]] || { echo "Google Chrome is not here"; exit 2; }
label=dev.spike.e16; target=gui/$(id -u); result=$PWD/e16-result
scratch=$(mktemp -d "${TMPDIR:-/tmp}/e16-job.XXXXXX")
show=0
finish() {
  launchctl bootout "$target/$label" 2>/dev/null || true
  (( show )) && kill $show 2>/dev/null || true
  # Chrome of this test alone: its profile folder carries the name of the spike.
  pkill -f "user-data-dir=.*/e16-" 2>/dev/null || true
  sleep 1
  mkdir -p "$result"
  [[ -f "$scratch/out/e16.json" ]] && cp "$scratch/out/e16.json" "$result/"
  rm -rf "$scratch" "${TMPDIR:-/tmp}"/e16-*(N/)
  launchctl print "$target/$label" >/dev/null 2>&1 && echo "THE JOB IS STILL LOADED" || echo "the job is gone"
  pgrep -f "user-data-dir=.*/e16-" >/dev/null && echo "A CHROME OF THE TEST STILL RUNS" || echo "no Chrome of the test is left"
  echo "the figures: $result/e16.json"
}
trap finish EXIT; trap 'exit 130' INT TERM
mkdir "$scratch/out"; : > "$scratch/log"
cat > "$scratch/inside.sh" <<I
cd ${(q)here}
export OUT=${(q)scratch}/out TMPDIR=${(q)scratch}/ E16_HOST=${(q)address} MINUTES=$minutes SECONDS_EACH=${SECONDS_EACH:-60}
${(q)node} lab.ts q2,q5,q6,owner
echo "ENDED \$?"
I
cat > "$scratch/job.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array><string>/bin/zsh</string><string>$scratch/inside.sh</string></array>
<key>RunAtLoad</key><true/><key>ProcessType</key><string>Interactive</string>
<key>StandardOutPath</key><string>$scratch/log</string><key>StandardErrorPath</key><string>$scratch/log</string>
</dict></plist>
P
launchctl bootstrap "$target" "$scratch/job.plist"
tail -n +1 -f "$scratch/log" & show=$!
until grep -q '^ENDED ' "$scratch/log"; do
  sleep 2
  launchctl print "$target/$label" >/dev/null 2>&1 || { echo "the job has ended by itself"; break; }
done
