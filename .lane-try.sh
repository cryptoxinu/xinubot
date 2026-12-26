E=0
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }
for p in DaemonHost Backup; do limit 700 swift test --package-path apps/mac/Packages/$p > $p.log 2>&1 || E=1; grep -E "error:|✘|Issue|Test run|failed" $p.log | tail -60 || true; done
limit 900 xcodebuild test -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO > host.log 2>&1 || E=1
grep -E "error:|✘|Test run|Executed|TEST (FAILED|SUCCEEDED)|Issue" host.log | tail -60 || true
limit 400 node --test --test-force-exit tools/test/install/home.test.ts || E=1
XINU_HOME_REAL=yes limit 900 node --test --test-force-exit tools/test/install/home-real.test.ts || E=1
for f in "/Library/Application Support/XinuHome"/*/open-volume.log; do [ ! -e "$f" ] || sudo cat "$f"; done
exit $E
