#!/bin/bash
# measure.sh <mac|sim|phone> <app> <folder for the results> [name of the simulator or the phone]
# Runs the app with a capture of the network beside it, looks at the disk and the memory from outside, and takes pictures of
# the screen. Needs the right to capture (sudo). `judge.ts` reads the folder. With E23_SITTING=1 it is the owner's sitting:
# the short run, without what only a rented Mac may do.
# The files that sudo's output goes to are ours.
# shellcheck disable=SC2024
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
kind="$1" app="$2" out="$3" device="${4:-}"
id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/$([[ $kind == mac ]] && echo Contents/)Info.plist")"
run="r$RANDOM$RANDOM"
sitting="${E23_SITTING:-0}"
[[ "$kind" != phone ]] || sitting=1
mkdir -p "$out"
work="$(mktemp -d)"
touch "$work/began"
tap='' sampler='' interface=''
stop() {
  [[ -z "$sampler" ]] || kill "$sampler" 2>/dev/null
  [[ -z "$tap" ]] || sudo pkill -INT -f "$work/packets" 2>/dev/null
  [[ -z "$interface" ]] || rvictl -x "$device" >/dev/null 2>&1
  sudo rm -rf "$work"
}
trap stop EXIT
say() { echo "== $(date +%T) $*"; }

# launch <log> <seconds> <arguments>: until the app says that it has finished, or a line of <wait for> comes.
launch() {
  local log="$1" limit="$2" until="$3"; shift 3
  case "$kind" in
    mac) "$app/Contents/MacOS/E23" "$@" >"$log" 2>"$log.err" & ;;
    sim) xcrun simctl launch --console --terminate-running-process "$device" "$id" "$@" >"$log" 2>"$log.err" & ;;
    phone) xcrun devicectl device process launch --console --terminate-existing --device "$device" "$id" -- "$@" >"$log" 2>"$log.err" & ;;
  esac
  local pid=$! end=$((SECONDS + limit))
  while ((SECONDS < end)) && ! grep -q "$until" "$log" 2>/dev/null && kill -0 "$pid" 2>/dev/null; do sleep 1; done
  grep -q "$until" "$log" || echo "NOT REACHED: $until in $* ($(tail -c 200 "$log.err" | tr '\n' ' '))" | tee -a "$out/trouble.txt"
  launched=$pid
}
end_it() {
  # An app of the simulator is a process of this Mac.
  if [[ "$kind" == phone ]]; then kill "$launched" 2>/dev/null; else pkill -9 -f '/E23.app/.*E23( |$)|/E23.app/E23' 2>/dev/null; fi
  wait "$launched" 2>/dev/null
  return 0
}
picture() {
  case "$kind" in
    mac) screencapture -x "$out/$1.png" 2>/dev/null ;;
    sim) xcrun simctl io "$device" screenshot "$out/$1.png" >/dev/null 2>&1 ;;
  esac
  return 0
}

if [[ "$kind" == phone ]]; then
  PATH="$PATH:/Library/Apple/usr/bin"
  interface="$(rvictl -s "$device" | grep -oE 'rvi[0-9]+' | head -1)"
  [[ -n "$interface" ]] || { echo "no capture of the phone: is it at the cable, unlocked and trusted?"; exit 2; }
  sudo tcpdump -i "$interface" -s 600 -w "$work/packets" >"$out/tcpdump.txt" 2>&1 &
else
  sudo tcpdump -i pktap,all -s 600 -w "$work/packets" >"$out/tcpdump.txt" 2>&1 &
fi
tap=$!
if [[ "$kind" != phone ]]; then
  (while true; do ps -axo pid=,rss=,comm= | awk -v at="$(date +%s)" '/WebKit.WebContent/ { print at, $1, int($2 / 1024) }'; sleep 1; done) >"$out/processes.txt" &
  sampler=$!
fi
sleep 4

say "$kind: every case"
launch "$out/events.txt" 1000 '"kind":"finished"' --run "$run" --mode "$([[ $sitting == 1 ]] && echo sitting || echo all)"
picture end; end_it
sleep 2

say "$kind: the capture"
sudo pkill -INT -f "$work/packets"; wait "$tap" 2>/dev/null; tap=''
# Only what bears one of our names, addresses or ports, or comes from the web engine, is kept. Nothing else of this machine.
sudo tcpdump -r "$work/packets" -k NP -n -tt 2>>"$out/tcpdump.txt" |
  grep -E "e23\.example|198\.51\.100\.|\.4731[0-3][ :>]|[Ww]eb[Kk]i" | cut -c1-400 >"$out/packets.txt"
echo "$(wc -l <"$out/packets.txt") packets kept of $(sudo tcpdump -r "$work/packets" -n 2>/dev/null | wc -l | tr -d ' ')" | tee "$out/packets-count.txt"

if [[ "$kind" == phone ]]; then
  # A page is open while the app is ended; the next start looks for what is left.
  launch "$out/leave.txt" 60 '"kind":"left-open"' --run "$run" --mode leave --case closed; end_it
  launch "$out/look.txt" 60 '"kind":"finished"' --run "$run" --mode look; end_it
  say 'phone: done'; exit 0
fi

roots() {
  if [[ "$kind" == mac ]]; then
    echo "$HOME/Library/Containers/$id"; echo "$HOME/Library/WebKit"; echo "$HOME/Library/Caches"; echo "$HOME/Library/HTTPStorages"
    echo /private/var/folders
  else echo "$HOME/Library/Developer/CoreSimulator/Devices/$device/data"; fi
}
for how in open closed; do
  say "$kind: ended while the page is open ($how)"
  launch "$out/leave-$how.txt" 60 '"kind":"left-open"' --run "$run" --mode leave --case "$how"
  end_it; sleep 5
  while read -r root; do
    echo "in $(basename "$root")"; sudo python3 -I "$here/search.py" "$work/began" "E23KEPT-leave-$how-$run" "$root"
  done < <(roots) >"$out/disk-$how.txt" 2>&1
done

[[ "$sitting" == 0 ]] || { say "$kind: done"; exit 0; }

for how in closed leaky; do
  say "$kind: the memory of the page's process ($how)"
  launch "$out/memory-$how.txt" 60 '"kind":"holding"' --run "$run" --mode memory --case "$how"
  # The secret is made up and new in each run.
  secret="$(grep -oE 'E23SECRET[^"]+' "$out/memory-$how.txt" | head -1)"
  for who in app page; do
    pid="$(grep '"kind":"holding"' "$out/memory-$how.txt" | grep -oE "\"$who\":[0-9]+" | head -1 | cut -d: -f2)"
    echo "$how $who"
    footprint -p "$pid" 2>/dev/null | grep -i 'footprint' | head -2
    sudo gcore -o "$work/core" "$pid" >"$work/gcore.txt" 2>&1 & g=$!
    for _ in {1..90}; do kill -0 $g 2>/dev/null || break; sleep 1; done; sudo kill $g 2>/dev/null
    if [[ ! -s "$work/core" ]]; then
      sudo lldb --batch -p "$pid" -o "process save-core --style modified-memory $work/core" >>"$work/gcore.txt" 2>&1 & g=$!
      for _ in {1..90}; do kill -0 $g 2>/dev/null || break; sleep 1; done; sudo kill $g 2>/dev/null
    fi
    if [[ -s "$work/core" ]]; then
      sudo python3 -I "$here/search.py" - "$secret,E23SECRET" "$work/core"; sudo du -m "$work/core" | cut -f1 | sed 's/^/MB /'
    else echo "NO IMAGE: $(tr '\n' ' ' <"$work/gcore.txt" | cut -c1-300)"; fi
    sudo rm -f "$work/core"
  done >>"$out/memory.txt" 2>&1
  end_it
done

for how in open closed; do
  for way in camera microphone screen place motion paste file print share fullscreen notify passkey pay speech; do
    [[ $how == closed && ! " camera place file share print passkey " == *" $way "* ]] && continue
    log="$out/prompt-$how-$way.txt"
    launch "$log" 25 '"kind":"device"' --run "$run" --mode prompt --way "$way" --case "$how"
    picture "prompt-$how-$way"; end_it
  done
done
say "$kind: done"
