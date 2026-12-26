cd "$GITHUB_WORKSPACE"
P=apps/shared/Packages; D="$RUNNER_TEMP"; at() { echo "[$SECONDS s] $*"; }
export XINU_SERVER="node $GITHUB_WORKSPACE/daemon/test/support/mac-server.ts"
say() { grep -E "✘|error:|Test run with|^✖|^ℹ (pass|fail|skipped) " | sort | uniq -c | head -20 || true; }
# the shell and its sandbox: with the repair, and without it
C="test/tools/containment-tools.test.ts"
(cd daemon && node --test $C) > "$OUT/shell-with.txt" 2>&1 || true; echo "== shell with"; grep -E "canary|recheck|^✖|^ℹ (pass|fail|skipped)" "$OUT/shell-with.txt" || true; at shell
cp daemon/src/tools/shell/module.ts "$D/module.ts"
python3 - <<'P'
p='daemon/src/tools/shell/module.ts'
s=open(p).read()
a="const isUnknown = worked.length > 0 && worked.every((word) => word === UNFINISHED);"
assert a in s
s=s.replace(a,"const isUnknown = UNFINISHED === '';")
b="if (!isUnknown) holes = worked;"
assert b in s
open(p,'w').write(s.replace(b,""))
P
(cd daemon && node --test --test-name-pattern="canary_without_an_answer|canary_found_a_hole" $C) > "$OUT/shell-without.txt" 2>&1 || true
echo "== shell without"; grep -E "canary|^ℹ (pass|fail)|^  [+-] |sandbox_" "$OUT/shell-without.txt" | head -12 || true
cp "$D/module.ts" daemon/src/tools/shell/module.ts; at shell-without
# the packages as they are joined; the tests with a server apart from the rest, as the whole suite runs them
(cd $P/XinuStore && swift test --scratch-path "$D/store") > "$OUT/store.txt" 2>&1 || true; echo "== store"; say < "$OUT/store.txt"; at store
(cd $P/XinuSync && swift test --scratch-path "$D/sync" --skip AgainstAServer) > "$OUT/sync.txt" 2>&1 || true; echo "== sync"; say < "$OUT/sync.txt"; at sync
(cd $P/XinuSync && swift test --skip-build --scratch-path "$D/sync" --filter AgainstAServer) > "$OUT/server.txt" 2>&1 || true; echo "== sync with a server"; say < "$OUT/server.txt"; at server
rm -rf "$D/sync" "$D/store"
# the phone
X=(-project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -destination "platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE" -derivedDataPath "$D/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)
xcodebuild build-for-testing "${X[@]}" > "$OUT/build.txt" 2>&1 || { grep error: "$OUT/build.txt" | head; exit 1; }
at built
U=$(xcrun simctl list devices available "iOS $SIM_OS" | grep -F "$SIM_DEVICE (" | head -1 | grep -oE '[0-9A-F-]{36}')
xcrun simctl boot "$U" || true; xcrun simctl bootstatus "$U" -b > /dev/null
xcrun simctl install "$U" "$D/dd/Build/Products/Debug-iphonesimulator/Xinu Bot.app"; at booted
phone() { # name times test
  xcodebuild test-without-building "${X[@]}" -only-testing:XinuPhoneUITests/$3 -test-iterations $2 > "$OUT/phone-$1.txt" 2>&1 || true
  echo "== $3"; tail -4 "$OUT/phone-$1.txt" | cut -c1-200; grep -E "^Test Case.*(passed|failed)|error: -| is .* then .* high" "$OUT/phone-$1.txt" | cut -c1-260 || true; at "$1"; }
phone sheet 3 GrantSheetUITests/testAChangeOfTheRulesIsDropped
phone letters 2 AccessibilityUITests/testBotsAndTalk
phone impostor 2 LinkUITests/testAnImpostorInTheMiddleOfATalkGetsNothing
