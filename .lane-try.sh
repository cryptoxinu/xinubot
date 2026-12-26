# Does everything in Swift compile? Every build runs, also after a red one, and only the errors are said.
set +e; red=0; D="$RUNNER_TEMP/dd"
b() { n="$1"; shift; s=$SECONDS; "$@" > "$OUT/$n.log" 2>&1; e=$?; echo "== $n: exit $e, $((SECONDS - s)) s"; grep -E 'error:' "$OUT/$n.log" | sort -u | head -60; [ $e -eq 0 ] || red=1; }
export COMPILER_INDEX_STORE_ENABLE=NO
node tools/src/shared-tests.ts write
b phone xcodebuild build-for-testing -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -destination "generic/platform=iOS Simulator" -derivedDataPath "$D/phone" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -IDEBuildingContinueBuildingAfterErrors=YES
b shared xcodebuild build-for-testing -workspace apps/shared/All.xcworkspace -scheme All -destination 'platform=macOS' -derivedDataPath "$D/shared" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -IDEBuildingContinueBuildingAfterErrors=YES
b mac_client xcodebuild build-for-testing -project apps/mac-client/XinuMac.xcodeproj -scheme XinuMac -destination 'platform=macOS' -derivedDataPath "$D/client" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -IDEBuildingContinueBuildingAfterErrors=YES
# The tests of the shared packages have parts that stand only on a phone. They are built here and not run.
b shared-phone xcodebuild build-for-testing -workspace apps/shared/All.xcworkspace -scheme All -destination "generic/platform=iOS Simulator" -derivedDataPath "$D/shared-phone" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -IDEBuildingContinueBuildingAfterErrors=YES
b host xcodebuild build-for-testing -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' -derivedDataPath "$D/host" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -IDEBuildingContinueBuildingAfterErrors=YES
b link swift build --build-tests --package-path apps/mac/Tools/xinu-link --scratch-path "$RUNNER_TEMP/link"
exit $red
