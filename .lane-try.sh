export TEST_RUNNER_XINU_PICTURES=$OUT/look
bad=0
T="platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE"
A="-project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -derivedDataPath $RUNNER_TEMP/dd CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO"
xcodebuild build-for-testing $A -destination "$T" > $OUT/build.log 2>&1 && echo "passed: the phone app builds" || { grep -E "error:" $OUT/build.log | sort -u | cut -c1-320 | head -60; exit 1; }
U=XinuPhoneUITests
ui() { local n=$1; shift; xcodebuild test-without-building $A -destination "$T" -resultBundlePath $RUNNER_TEMP/$n.xcresult "$@" > $OUT/ui-$n.log 2>&1 || { bad=1; echo "FAILED: $n"; }; grep -E "error:|Test Case.*(passed|failed)" $OUT/ui-$n.log | cut -c1-320 | head -60; xcrun xcresulttool export attachments --path $RUNNER_TEMP/$n.xcresult --output-path $OUT/pictures/$n > /dev/null || true; rm -rf $RUNNER_TEMP/$n.xcresult; }
mkdir -p $OUT/pictures
ui rules -only-testing:$U/RulesUITests -only-testing:$U/BotUITests -only-testing:$U/SpoofUITests/testSuggestionsAndRules
ui memory -only-testing:$U/MemoryUITests -only-testing:$U/SuggestionUITests
ui files -only-testing:$U/FilesUITests
[ -f apps/ios/UITests/TodayUITests.swift ] && ui today -only-testing:$U/TodayUITests -only-testing:$U/AccessibilityUITests/testToday -only-testing:$U/AccessibilityUITests/testTodayWithLargeLetters
ui audit -only-testing:$U/AccessibilityUITests/testEditors
node tools/src/shared-tests.ts write > /dev/null
xcodebuild test -workspace apps/shared/All.xcworkspace -scheme All -destination "$T" -only-testing:XinuFeaturesTests -derivedDataPath $RUNNER_TEMP/dd CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > $OUT/phone-tests.log 2>&1 || { bad=1; echo "FAILED: XinuFeatures on the phone"; }
grep -E "✘|error:|Test run with" $OUT/phone-tests.log | sort -u | cut -c1-320 | head -60
exit $bad
