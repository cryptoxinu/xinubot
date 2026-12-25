SIM="platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE"; DD="$RUNNER_TEMP/dd"; bad=0
part() { # A new part begins only while there is time for it. Whatever did not run says so.
  local name=$1; shift
  if (( SECONDS > 1380 )); then echo "PART $name: NOT RUN, no time left"; bad=1; return 0; fi
  local at=$SECONDS end=passed
  "$@" > "$OUT/$name.log" 2>&1 || { end=failed; bad=1; }
  echo "PART $name: $end after $((SECONDS - at)) s"
  grep -E "error:|✘|with [0-9]+ failure|Test run with|Failing tests" "$OUT/$name.log" | sort -u | tail -15 | cut -c1-300 || true
}
pack() { # <package> <destination>
  (cd "apps/shared/Packages/$1" && xcodebuild test -scheme "$1" -destination "$2" -derivedDataPath "$DD" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)
}
part phone-screens xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone \
  -only-testing:XinuPhoneUITests/GrantSheetUITests \
  -only-testing:XinuPhoneUITests/AccessibilityUITests/testSigning \
  -only-testing:XinuPhoneUITests/AccessibilityUITests/testSigningWithLargeLetters \
  -destination "$SIM" -derivedDataPath "$DD" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO
part features-phone pack XinuFeatures "$SIM"
for p in XinuFeatures XinuCards XinuSecurity XinuSync XinuProtocol XinuStore; do part "$p-mac" pack "$p" 'platform=macOS'; done
part helper-core swift test --package-path apps/mac/Packages/HelperCore --scratch-path "$RUNNER_TEMP/helper"
exit $bad
