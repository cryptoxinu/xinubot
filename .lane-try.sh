# t3/screens-say (CHANGES 1220), one Mac: the packages it touched, Xinu Host's window for keys, and new pictures of the Mac.
# A good end: no "FAILED" but for pictures without a reference or with another one; those lie in $OUT/look.
# The red proofs are in scratch/reds/screens-say-2.sh, for the common frame.
export XINU_PICTURES=$OUT/look TEST_RUNNER_XINU_PICTURES=$OUT/look
bad=0
set +e
say() { grep -E "✘|error:|Test run with|Executed" "$1" | sort -u | cut -c1-320 | head -80; }
pkg() { local n; n=$(basename "$1"); swift test --no-parallel --package-path "$1" --scratch-path "$RUNNER_TEMP/$2" -Xswiftc -continue-building-after-errors > "$OUT/$n.log" 2>&1 || { bad=1; echo "FAILED: $n"; }; say "$OUT/$n.log"; }
xcrun swift-format lint --strict --recursive --parallel apps || { bad=1; echo "FAILED: style"; }
P=apps/shared/Packages
pkg $P/Look sp; pkg $P/XinuCards sp; pkg $P/XinuSync sp; pkg $P/XinuRooms sp; pkg $P/XinuFeatures sp
pkg apps/mac/Packages/Permissions perm
xcodebuild test -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' -only-testing:XinuHostTests \
  -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/host.log" 2>&1 || { bad=1; echo "FAILED: XinuHost"; }
say "$OUT/host.log"
exit $bad
