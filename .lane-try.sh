
bad=0
T="$RUNNER_TEMP/clean"
node tools/src/publish.ts --out "$T" || bad=1
cd "$T"; git init --quiet; git add --all
pnpm install --frozen-lockfile > "$OUT/install.txt" 2>&1 || exit 2
step() { local name=$1; shift; echo "== $name"; "$@" > "$OUT/$name.txt" 2>&1 || { bad=1; echo "FAILED $name"; grep -E "error:|failed|✘" "$OUT/$name.txt" | head -20; }; }
step format xcrun swift-format lint --strict --recursive apps
step generate pnpm xcode:generate
step host xcodebuild test -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination "platform=macOS" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO
step phone-build xcodebuild build-for-testing -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -destination "generic/platform=iOS Simulator" -derivedDataPath "$RUNNER_TEMP/dd2" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO
export XINU_SERVER="node $T/daemon/test/support/mac-server.ts"
step chain swift test --package-path apps/mac/Tools/xinu-link --scratch-path "$RUNNER_TEMP/link" --filter WholeChainTests
tail -n 3 "$OUT"/{host,phone-build,chain}.txt
exit $bad
