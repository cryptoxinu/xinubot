set +e; bad=0
# The picture taker asks first whether a view paints anything. Every package that takes pictures, on the Mac and in the simulator.
node tools/src/shared-tests.ts write
x() { # <name> <destination> <what>
  local n=$1 d=$2; shift 2
  xcodebuild test -workspace apps/shared/All.xcworkspace -scheme All -destination "$d" "$@" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -IDEBuildingContinueBuildingAfterErrors=YES > "$OUT/$n.log" 2>&1; local r=$?
  echo "== $n: exit $r, at $SECONDS s"; grep -aE "swift:[0-9]+:[0-9]+: error:|Test run with [1-9]" "$OUT/$n.log" | sort -u | cut -c1-260 | head -20
  grep -aqE "Test run with [1-9]" "$OUT/$n.log" || { echo "WRONG: $n ran no test"; bad=1; }
  echo "$n: without a reference: $(grep -aE '✘ Test .*recorded' "$OUT/$n.log" | grep -c 'is missing')"
  grep -aE "✘ Test .*recorded" "$OUT/$n.log" | grep -v "is missing" | sort -u | cut -c1-300 | sed 's/^/WRONG: /' > "$RUNNER_TEMP/w"; [ -s "$RUNNER_TEMP/w" ] && { bad=1; head -30 "$RUNNER_TEMP/w"; }
  grep -aqE "✔ Test anEmptyPictureIsNone\(\) passed" "$OUT/$n.log" && echo "anEmptyPictureIsNone is green" || { echo "WRONG: anEmptyPictureIsNone is not green"; bad=1; }; }
F=XinuFeaturesTests
draw="-only-testing:LookTests -only-testing:XinuCardsTests -only-testing:XinuKitTests -only-testing:XinuRoomsTests -only-testing:$F/PickerPictures -only-testing:$F/CardPictures -only-testing:$F/MemoryTests -only-testing:$F/SharesTests -only-testing:$F/PermissionsTests -only-testing:$F/PlainViewTests -only-testing:$F/ExactlyTests"
phone="platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE"
x mac "platform=macOS" $draw
x phone "$phone" $draw
# XinuSync again and again: before the repairs one in four runs was red, each time another test.
sync() { local n=$1; shift; xcodebuild test -workspace apps/shared/All.xcworkspace -scheme All -destination "platform=macOS" "$@" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/$n.log" 2>&1; local r=$?; echo "== $n: exit $r, at $SECONDS s: $(grep -aE 'Test run with [1-9]' "$OUT/$n.log" | tail -1)"; grep -aE "error:|✘ Test .*recorded" "$OUT/$n.log" | sort -u | cut -c1-260 | head -8; return $r; }
for n in 1 2 3 4 5 6 7 8; do sync "sync-$n" -only-testing:XinuSyncTests || { bad=1; echo "WRONG: sync-$n"; }; [ $SECONDS -gt 2500 ] && { echo "the time is over after $n runs"; break; }; done
W=apps/shared/Packages/XinuSync/Sources/XinuSync/Workspace.swift
sed -i '' 's/^    guard !isClosed else { return }$//' $W; git diff --quiet -- $W && { echo "WRONG: nothing broken"; bad=1; }
sync red-closed -only-testing:XinuSyncTests/LockTests
grep -aqE "✘ Test aClosedOneAsksForNoPush\(\) recorded" "$OUT/red-closed.log" && echo "red as it has to be: a closed one asks for no push" || { echo "WRONG: aClosedOneAsksForNoPush stays green without the repair"; bad=1; }
git checkout -q -- $W
exit $bad
