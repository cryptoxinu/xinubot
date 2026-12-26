bad=0; root="$PWD"
note() { [ "$1" = 0 ] && echo "passed: $2" || { echo "failed: $2"; bad=1; }; }
run() { # run <name> <package> <destination> [xcodebuild arguments]
  r=0; (cd "$root/apps/shared/Packages/$2" && xcodebuild test -scheme "$2" -destination "$3" "${@:4}" \
    -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO) > "$OUT/$1.log" 2>&1 || r=$?
  grep -E 'error:|✘|Test run with' "$OUT/$1.log" | head -30 || true; note $r "$1"
}
run mac-features XinuFeatures 'platform=macOS'
exit $bad
