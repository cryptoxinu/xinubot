set +e
say() { echo "== $1: $2 ($((SECONDS / 60)) min)" | tee -a "$OUT/summary.txt"; }
run() { n=$1; s=$2; shift 2; perl -e 'alarm shift; exec @ARGV' "$s" "$@" > "$OUT/$n.log" 2>&1; say "$n" $?; grep -aE "Test [Cc]ase .*(passed|failed)|error: |✘|✖|Test run with|Executed [0-9]" "$OUT/$n.log" | cut -c1-600 | tail -30; }
D="platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE"
UI() { n=$1; s=$2; shift 2; run "$n" "$s" xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone "$@" -destination "$D" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO; }
R=-only-testing:XinuPhoneUITests/ReconnectUITests
UI phone 1080 $R -only-testing:XinuPhoneUITests/LinkUITests/testAnImpostorInTheMiddleOfATalkGetsNothing
S=apps/shared/Packages/XinuFeatures/Sources/Thread/ThreadScreen.swift
sed -i '' 's/\.safeAreaInset(edge: \.bottom, spacing: 0)/.safeAreaBar(edge: .bottom, spacing: 0)/' $S; git diff --stat
UI RED-phone 540 $R/testFirstSeed $R/testThirdSeed
git checkout -q -- $S
tries() { e=$((SECONDS + 780)); for i in $(seq 20); do for f in "$@"; do [ $SECONDS -lt $e ] || return; b=$SECONDS; (cd "${f%%/*}" && node --test "${f#*/}") > "$OUT/last-$1.log" 2>&1; r=$?; echo "TRY $i $f: $r in $((SECONDS - b)) s" >> "$OUT/tries.txt"; [ $r = 0 ] || cp "$OUT/last-$1.log" "$OUT/red-$i-$(basename "$f").log"; done; done; }
OLD=$OUT; mkdir -p "$OUT/last-daemon/test/isolation" "$OUT/last-daemon/test/store"
tries daemon/test/isolation/apart.test.ts & a=$!
tries daemon/test/store/crash.test.ts & b=$!
(for f in daemon/test/vault/home-git.test.ts daemon/test/bots/by-hand.test.ts evals/test/tasks/archive.test.ts; do (cd "${f%%/*}" && node --test "${f#*/}") > "$OUT/once-$(basename "$f").log" 2>&1; echo "ONCE $f: $?" >> "$OUT/tries.txt"; done) & c=$!
node tools/src/shared-tests.ts write
export TEST_RUNNER_XINU_SERVER="node $PWD/daemon/test/support/mac-server.ts"
W="-workspace apps/shared/All.xcworkspace -scheme All -destination platform=macOS -derivedDataPath $RUNNER_TEMP/ds CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO"
run sync 660 xcodebuild test $W -only-testing:XinuSyncTests/PresenceTests -only-testing:XinuSyncTests/ReconnectAndTrust -only-testing:XinuSyncTests/PairingTests -only-testing:XinuSyncTests/OnePairingTests -only-testing:XinuSyncTests/AgainstAServer
run rules20 240 xcodebuild test-without-building $W '-only-testing:XinuSyncTests/AgainstAServer/aChangeOfTheRulesIsPutAwayWithoutAnApprovalKey()' -test-iterations 20
export TEST_RUNNER_XINU_NODE="$(command -v node)"
run host 420 xcodebuild test -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination platform=macOS -only-testing:XinuHostTests/SecretFormTests -derivedDataPath "$RUNNER_TEMP/dh" CODE_SIGNING_ALLOWED=NO
C=apps/shared/Packages/XinuSync/Sources/XinuSync/Client.swift
sed -i '' 's/^    phase = \.open(workspace)$/    phase = .broken/' $C; git diff --stat -- $C
run RED-not-open 300 xcodebuild test $W '-only-testing:XinuSyncTests/ReconnectAndTrust/anImpostorGetsNothingPrivate()' '-only-testing:XinuSyncTests/ReconnectAndTrust/aStreamThatNobodySignedIsNotRead()' '-only-testing:XinuSyncTests/PairingTests/newKeysKeepTheOutbox()' '-only-testing:XinuSyncTests/OnePairingTests/unpairingLeavesNothing()' '-only-testing:XinuSyncTests/OnePairingTests/lateWordsOfTheOldMacChangeNothing()' '-only-testing:XinuSyncTests/OnePairingTests/aRestoredMacGetsNothing()'
git checkout -q -- $C
wait $a $b $c
sort "$OUT/tries.txt" | awk '{print $1, $3, $4}' | sort | uniq -c; grep -v ': 0' "$OUT/tries.txt"
for f in "$OUT"/red-* "$OUT"/once-*; do echo "-- $f"; grep -aA10 -E '✖|AssertionError' "$f" | head -30; done
rm -rf "$OUT/last-daemon"; cat "$OUT/summary.txt"
[ "$(grep -v RED- "$OUT/summary.txt" | grep -vc ': 0 ')" = 0 ] && ! grep -q -v ': 0' "$OUT/tries.txt"
