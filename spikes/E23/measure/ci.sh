#!/bin/bash
# ci.sh: builds both apps on a rented Mac, measures the Mac app and the app in the simulator, and judges them. Needs $OUT and $RUNNER_TEMP.
set -uo pipefail
spike=spikes/E23 derived="$RUNNER_TEMP/dd" bad=0
{ sw_vers; csrutil status; xcodebuild -version; } | tee "$OUT/system.txt"
node --input-type=module -e "
  import { execFileSync } from 'node:child_process'
  import { toolPath } from '$PWD/tools/src/fetch-tools.ts'
  execFileSync(toolPath('xcodegen'), ['generate', '--quiet', '--spec', '$spike/app/project.yml', '--project', '$spike/app'], { stdio: 'inherit' })
" || exit 1

build() {
  local scheme="$1" where="$2" log="$OUT/build-$1.txt"; shift 2
  if xcodebuild build -quiet -project "$spike/app/E23.xcodeproj" -scheme "$scheme" -destination "$where" -derivedDataPath "$derived" \
    COMPILER_INDEX_STORE_ENABLE=NO "$@" >"$log" 2>&1; then
    echo "built $scheme"; grep -E 'warning:' "$log" | sort -u | cut -c1-240 | head -20; return 0
  fi
  echo "BUILD FAILED: $scheme"; grep -E 'error' "$log" | sort -u | cut -c1-300 | head -40; return 1
}
build E23Phone "platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE" CODE_SIGNING_ALLOWED=NO && sim=1 || { sim=0; bad=1; }
build E23Mac 'platform=macOS' CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= && mac=1 || { mac=0; bad=1; }

if [[ $sim == 1 ]]; then
  phone="$(xcrun simctl create e23 "$SIM_DEVICE" "com.apple.CoreSimulator.SimRuntime.iOS-${SIM_OS//./-}")"
  xcrun simctl boot "$phone"
fi
if [[ $mac == 1 ]]; then
  "$spike/measure/measure.sh" mac "$derived/Build/Products/Debug/E23.app" "$OUT/mac" 2>&1 | tee "$OUT/mac.log"
  node "$spike/measure/judge.ts" "$OUT/mac" | tee "$OUT/verdict-mac.txt"
fi
if [[ $sim == 1 ]]; then
  xcrun simctl bootstatus "$phone" -b >/dev/null
  xcrun simctl install "$phone" "$derived/Build/Products/Debug-iphonesimulator/E23.app"
  "$spike/measure/measure.sh" sim "$derived/Build/Products/Debug-iphonesimulator/E23.app" "$OUT/sim" "$phone" 2>&1 | tee "$OUT/sim.log"
  node "$spike/measure/judge.ts" "$OUT/sim" | tee "$OUT/verdict-sim.txt"
  xcrun simctl delete "$phone"
fi
[[ $bad == 0 ]]
