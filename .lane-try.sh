bad=0
say() { if [ "$1" = 0 ]; then echo "SWIFT passed: $2"; else bad=$((bad+1)); echo "SWIFT failed: $2"; fi; grep -E '✘|error:|Test run with|Executed [0-9]+ test' "$OUT/$3.log" | cut -c1-300 | head -40 || true; }
for p in shared/Packages/XinuSync shared/Packages/XinuLink shared/Packages/XinuProtocol shared/Packages/XinuSecurity mac/Packages/HelperCore shared/Packages/XinuFeatures; do
  n="${p##*/}"; r=0; swift test --package-path "apps/$p" > "$OUT/$n.log" 2>&1 || r=1; say $r "$n" "$n"
done
r=0; XINU_SERVER="node $PWD/daemon/test/support/mac-server.ts" swift test --package-path apps/shared/Packages/XinuSync --filter AgainstAServer > "$OUT/server.log" 2>&1 || r=1; say $r "the real client against the real daemon" server
id="$(xcrun simctl list devices available "iOS $SIM_OS" | grep -F "$SIM_DEVICE (" | head -1 | grep -oE '[0-9A-F-]{36}')"
xcrun simctl boot "$id" || true; xcrun simctl bootstatus "$id" > /dev/null || true
T=XinuPhoneUITests/PairingUITests
r=0; xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -only-testing:$T/testACodeWhoseTimeIsOver -only-testing:$T/testAMacInThePlaceOfTheFirstTakesThePhoneBack -only-testing:$T/testTheEarlierMacIsPausedBeforeTheOtherTakesOver -destination "platform=iOS Simulator,id=$id" -derivedDataPath "$RUNNER_TEMP/dd" -resultBundlePath "$RUNNER_TEMP/r.xcresult" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/phone.log" 2>&1 || r=1; say $r "three pairing screens of the phone" phone
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/r.xcresult" --output-path "$OUT/pictures" || true
r=0; xcodebuild build-for-testing -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/host.log" 2>&1 || r=1; say $r "Xinu Host builds" host
[ "$bad" = 0 ]
