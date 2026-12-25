bad=0
say() { if [ "$1" = 0 ]; then echo "SWIFT passed: $2"; else bad=$((bad+1)); echo "SWIFT failed: $2"; fi; grep -E '✘|error:|Test run with|Executed [0-9]+ test' "$OUT/$3.log" | cut -c1-300 | head -40 || true; }
for p in XinuSync XinuLink XinuFeatures; do
  r=0; swift test --package-path "apps/shared/Packages/$p" > "$OUT/$p.log" 2>&1 || r=1; say $r "$p" "$p"
done
r=0; XINU_SERVER="node $PWD/daemon/test/support/mac-server.ts" swift test --package-path apps/shared/Packages/XinuSync --filter AgainstAServer > "$OUT/server.log" 2>&1 || r=1; say $r "the real client against the real daemon" server
r=0; xcodebuild build-for-testing -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/host.log" 2>&1 || r=1; say $r "Xinu Host builds" host
r=0; xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -only-testing:XinuPhoneUITests/PairingUITests -destination "platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/phone.log" 2>&1 || r=1; say $r "the pairing screens of the phone" phone
[ "$bad" = 0 ]
