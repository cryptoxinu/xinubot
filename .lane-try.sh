set +e
bad=""
for p in XinuProtocol XinuStore XinuSync XinuCards XinuFeatures; do
  swift test --package-path "apps/shared/Packages/$p" --scratch-path "$RUNNER_TEMP/spm-$p" > "$OUT/$p.txt" 2>&1 || bad="$bad $p"
  rm -rf "$RUNNER_TEMP/spm-$p"
  grep -E "error:|✘|Test run with" "$OUT/$p.txt" | sort -u | head -40
done
xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -only-testing:XinuPhoneUITests/LongWorkUITests \
  -destination "platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE" -derivedDataPath "$RUNNER_TEMP/dd" \
  -resultBundlePath "$RUNNER_TEMP/work.xcresult" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/phone.txt" 2>&1 || bad="$bad phone"
grep -E "error:|Executed|passed|failed" "$OUT/phone.txt" | sort -u | head -40
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/work.xcresult" --output-path "$OUT/pictures" > /dev/null 2>&1
echo "failed:$bad"
[ -z "$bad" ]
