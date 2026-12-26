bad=0
say() { if [ "$1" = 0 ]; then echo "SWIFT passed: $2"; else bad=$((bad+1)); echo "SWIFT failed: $2"; fi; grep -E '✘|error:|Test run with|Executed [0-9]+ test' "$OUT/$3.log" | cut -c1-300 | head -40 || true; }
# Whether a connection over IPv6 to an address of nobody is still allowed beside the rule.
sandbox-exec -p '(version 1)(allow default)(deny network-outbound (local tcp "localhost:*"))' /usr/bin/nc -v -z -w 2 2001:db8::1 9 2>&1 | sed 's/^/V6 inside: /' || true
/usr/bin/nc -v -z -w 2 2001:db8::1 9 2>&1 | sed 's/^/V6 outside: /' || true
r=0; swift test --package-path apps/mac/Packages/DaemonHost --filter LinkSandboxTests > "$OUT/sandbox.log" 2>&1 || r=1; say $r "the sandbox of the link" sandbox
for p in shared/Packages/XinuStore shared/Packages/XinuSync shared/Packages/XinuLink shared/Packages/XinuSecurity mac/Packages/HelperCore shared/Packages/XinuFeatures; do
  n="${p##*/}"; r=0; swift test --package-path "apps/$p" > "$OUT/$n.log" 2>&1 || r=1; say $r "$n" "$n"
done
id="$(xcrun simctl list devices available "iOS $SIM_OS" | grep -F "$SIM_DEVICE (" | head -1 | grep -oE '[0-9A-F-]{36}')"
xcrun simctl boot "$id" || true; xcrun simctl bootstatus "$id" > /dev/null || true
T=XinuPhoneUITests/PairingUITests
r=0; xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -only-testing:$T/testAnotherMacNeedsAnEmptyPhone -only-testing:$T/testWhatIsLeftAfterTheOtherMacTookOver -only-testing:$T/testTheEarlierMacIsPausedBeforeTheOtherTakesOver -only-testing:$T/testAnEarlierMacThatIsDownSaysSo -destination "platform=iOS Simulator,id=$id" -derivedDataPath "$RUNNER_TEMP/dd" -resultBundlePath "$RUNNER_TEMP/r.xcresult" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/phone.log" 2>&1 || r=1; say $r "four pairing screens of the phone" phone
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/r.xcresult" --output-path "$OUT/pictures" || true
r=0; xcodebuild build-for-testing -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/host.log" 2>&1 || r=1; say $r "Xinu Host builds" host
[ "$bad" = 0 ]
