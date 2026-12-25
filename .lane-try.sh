bad=0
say() { if [ "$1" = 0 ]; then echo "SWIFT passed: $2"; else bad=$((bad+1)); echo "SWIFT failed: $2"; fi; grep -E '✘|error:|Test run with|Executed [0-9]+ test' "$OUT/$3.log" | cut -c1-300 | head -40 || true; }
for p in shared/Packages/XinuSync shared/Packages/XinuLink shared/Packages/XinuProtocol shared/Packages/XinuSecurity mac/Packages/HelperCore shared/Packages/XinuFeatures; do
  n="${p##*/}"; r=0; swift test --package-path "apps/$p" > "$OUT/$n.log" 2>&1 || r=1; say $r "$n" "$n"
done
id="$(xcrun simctl list devices available "iOS $SIM_OS" | grep -F "$SIM_DEVICE (" | head -1 | grep -oE '[0-9A-F-]{36}')"
xcrun simctl boot "$id" || true; xcrun simctl bootstatus "$id" > /dev/null || true
r=0; xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -only-testing:XinuPhoneUITests/PairingUITests/testACodeWhoseTimeIsOver -only-testing:XinuPhoneUITests/PairingUITests/testAMacInThePlaceOfTheFirstTakesThePhoneBack -destination "platform=iOS Simulator,id=$id" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/phone.log" 2>&1 || r=1; say $r "two pairing screens of the phone" phone
[ "$bad" = 0 ]
