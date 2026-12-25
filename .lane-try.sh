cd "$GITHUB_WORKSPACE"
dd="$RUNNER_TEMP/dd"; B=dev.example.xinubot.phone; DEST="platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE"
X=(-project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -destination "$DEST" -derivedDataPath "$dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)
at() { echo "[$SECONDS s] $*"; }
xcodebuild build-for-testing "${X[@]}" > "$OUT/build.txt" 2>&1 || { grep -E "error:" "$OUT/build.txt" | head; exit 1; }
at built
U=$(xcrun simctl list devices available "iOS $SIM_OS" | grep -F "$SIM_DEVICE (" | head -1 | grep -oE '[0-9A-F-]{36}')
xcrun simctl boot "$U" || true; xcrun simctl bootstatus "$U" -b > /dev/null; xcrun simctl install "$U" "$dd/Build/Products/Debug-iphonesimulator/Xinu Bot.app"
at booted
shot() { xcrun simctl io "$U" screenshot --type=jpeg "$OUT/$1.jpg" > /dev/null 2>&1; sips -Z 640 "$OUT/$1.jpg" > /dev/null 2>&1; }
go() { # demo open
  env SIMCTL_CHILD_XINU_DEMO=$1 SIMCTL_CHILD_XINU_OPEN=$2 SIMCTL_CHILD_XINU_STILL=1 SIMCTL_CHILD_XINU_FACTS=1 SIMCTL_CHILD_XINU_PACE=5 \
    xcrun simctl launch --terminate-running-process "$U" $B > /dev/null; }
for size in medium; do go talks poppy; sleep 12
  for s in extra-small large extra-extra-extra-large accessibility-medium accessibility-extra-extra-extra-large large; do
    xcrun simctl ui "$U" content_size $s; sleep 0.3; shot "letters-$s-soon"; sleep 3; shot "letters-$s-later"; done; done
at letters
for i in 1 2 3 4 5 6; do yes > /dev/null & done
for i in $(seq 14); do go empty sign.rules; sleep 7; shot "sheet-$i"
  xcrun simctl spawn "$U" log show --last 9s --style compact --predicate 'process == "Xinu Bot" AND (eventMessage CONTAINS[c] "present")' 2>/dev/null | grep -iE "attempt|already|present.*(fail|not|while)" | cut -c1-400 | sed "s/^/$i: /" >> "$OUT/present.txt" || true; done
kill $(jobs -p) || true
stat -f "%z %N" "$OUT"/sheet-*.jpg; cat "$OUT/present.txt" | head -20 || true
at sheets
O=(); for t in GrantSheetUITests/testAChangeOfTheRulesIsDropped LinkUITests/testAnImpostorInTheMiddleOfATalkGetsNothing ComposerUITests/testAMessageGoesOutWhenTheLineIsBack; do O+=("-only-testing:XinuPhoneUITests/$t"); done
xcodebuild test-without-building "${X[@]}" "${O[@]}" -test-iterations 4 > "$OUT/tests.txt" 2>&1 || true
grep -E "^Test Case.*(passed|failed)|error: -" "$OUT/tests.txt" | cut -c1-300; at tests
[ $SECONDS -gt 1300 ] || xcodebuild test-without-building "${X[@]}" -only-testing:XinuPhoneUITests/AccessibilityUITests/testBotsAndTalk -test-iterations 3 > "$OUT/letters.txt" 2>&1 || true
grep -E "^Test Case.*(passed|failed)|error: -" "$OUT/letters.txt" | cut -c1-260; at done
