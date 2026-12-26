bad=0
say() { echo "== $*"; }
BEGAN=$SECONDS; LIMIT=$((44 * 60)); left() { echo $((LIMIT - (SECONDS - BEGAN))); }
# Does the app stop answering when the page of the lock is pulled down?
python3 - <<'PY'
f='apps/ios/UITests/HouseUITests.swift'
s=open(f).read().rstrip()
assert s.endswith('}')
s=s[:-1]+"""
  func testProbePull() {
    let end = Date(timeIntervalSinceNow: 720)
    var count = 0
    while Date() < end {
      rooms("house.stays")
      for _ in 0..<3 {
        tap("tile.Front door")
        comesToRest("part.safer")
        pullDown("part")
        count += 1
        print("PULLED \\(count)")
      }
    }
  }
}
"""
open(f,'w').write(s)
PY
DEST="platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE"
xc() {
  xcodebuild "$@" -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -destination "$DEST" \
    -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO
}
phone() { local name=$1; shift; NOW="$OUT/$name.txt"; echo "$NOW" > "$OUT/now"; xc test-without-building "$@" > "$NOW" 2>&1 & local job=$!
  while kill -0 $job 2>/dev/null; do
    if [ "$(left)" -lt 60 ]; then echo "== $name cut off: the time is over"; pkill -TERM -P $job; kill $job; break; fi
    sleep 3
  done
  wait $job
}
# Looks every two seconds. An app that works without a pause for 8 seconds, or a look of the test that takes over 10, is sampled.
seconds() { ps -o time= -p "$1" 2>/dev/null | awk -F: '{t=0; for(i=1;i<=NF;i++) t=t*60+$i; print int(t*100)}'; }
watch() {
  local hot=0 last=0 was='' n=0 quiet=0
  while sleep 2; do
    local pid file now age; pid=$(pgrep -nf '/Xinu Bot[.]app/Xinu Bot' || true); [ -n "$pid" ] || { hot=0; continue; }
    now=$(seconds "$pid" || true); now=${now:-0}
    if [ "$pid" = "$was" ] && [ $((now - last)) -ge 160 ]; then hot=$((hot + 1)); else hot=0; fi
    was=$pid; last=$now
    file=$(cat "$OUT/now" 2>/dev/null || true); [ -n "$file" ] || continue
    age=$(($(date +%s) - $(stat -f %m "$file")))
    [ $quiet -gt 0 ] && { quiet=$((quiet - 1)); continue; }
    if { [ $hot -ge 4 ] || [ $age -ge 11 ]; } && [ $n -lt 12 ]; then
      n=$((n + 1)); quiet=5
      { echo "SAMPLE $n at $(date -u +%T): pid $pid, busy checks $hot, no line for $age s, load $(sysctl -n vm.loadavg)"; tail -3 "$file" | cut -c1-200; ps -Ao %cpu,time,comm -r | head -8 || true; } >> "$OUT/samples.txt" 2>&1
      sudo sample "$pid" 4 5 -file "$OUT/sample-$n.txt" > /dev/null 2>&1 || true
      if [ $age -ge 11 ]; then for p in SpringBoard testmanagerd; do q=$(pgrep -nx $p || true); [ -n "$q" ] && sudo sample "$q" 2 5 -file "$OUT/sample-$n-$p.txt" > /dev/null 2>&1 || true; done; fi
      [ $n -le 3 ] && xcrun simctl spawn booted log show --last 1m --style compact --predicate 'process == "Xinu Bot"' 2>/dev/null | tail -150 > "$OUT/log-$n.txt" || true
      [ $n -le 4 ] && xcrun simctl io booted screenshot "$OUT/screen-$n.png" > /dev/null 2>&1 || true
    fi
  done
}
if xc build-for-testing > "$OUT/build.txt" 2>&1; then say "phone built after $((SECONDS - BEGAN)) s"; else say "phone NOT built"; grep error: "$OUT/build.txt" | head -20; exit 1; fi
# The Mac on which it was seen had much to do: a launch took 9 seconds.
yes > /dev/null & yes > /dev/null & LOAD="$(jobs -p | tr '\n' ' ')"
watch & WATCH=$!
tells() { grep -E "error:|^Test Case .*(passed|failed)|Executed" "$OUT/$1.txt" | cut -c1-260 | sort -u | head -45 || true; }
if phone probe -only-testing:XinuPhoneUITests/HouseUITests/testProbePull; then say "probe green"; else say "probe RED"; fi
say "$(grep -c 'PULLED' "$OUT/probe.txt" || true) pulls"; tells probe
if [ "$(left)" -gt 240 ]; then
  if phone again -only-testing:XinuPhoneUITests/HouseUITests/testWhatActsIsLargeEnoughAndStandsApart -test-iterations 15 -run-tests-until-failure; then say "again green"; else say "again RED or cut off, $(grep -c "^Test Case.*passed" "$OUT/again.txt" || true) passed before"; fi; tells again
fi
kill $WATCH $LOAD 2>/dev/null || true; sudo chmod -R a+r "$OUT" || true
cat "$OUT/samples.txt" 2>/dev/null || say "nothing was sampled"
for f in "$OUT"/sample-?.txt "$OUT"/sample-??.txt; do [ -e "$f" ] || continue; echo "=== $f"; grep -A45 -m1 'com.apple.main-thread' "$f" | cut -c1-190 || true; done
exit $bad
