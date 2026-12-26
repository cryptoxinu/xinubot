#!/bin/bash
# rehearse.sh: on a rented Mac, the worker's leash on both systems, and then the owner's sitting with a simulator in the iPhone's place:
# the same builds, the same file to open, the same text at the end. Needs $OUT and $RUNNER_TEMP.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)" folder="$RUNNER_TEMP/sitting" bad=0
gen="$(node --input-type=module -e "
  import { toolPath } from '$PWD/tools/src/fetch-tools.ts'
  import { cpSync } from 'node:fs'
  import { dirname } from 'node:path'
  cpSync(dirname(dirname(toolPath('xcodegen'))), '$RUNNER_TEMP/gen', { recursive: true, dereference: true })
  console.log('$RUNNER_TEMP/gen')")" || exit 1
export PATH="$gen/bin:$PATH"
number="$(xcrun simctl create e23 "$SIM_DEVICE" "com.apple.CoreSimulator.SimRuntime.iOS-${SIM_OS//./-}")"
xcrun simctl boot "$number"; xcrun simctl bootstatus "$number" -b >/dev/null
"$here/prepare.sh" rehearse "$number" "$folder" 2>&1 | tail -40 || bad=1
[[ -x "$folder/E23.command" ]] || { echo 'NO FILE TO OPEN'; exit 1; }
if [[ "${E23_LEASH:-1}" == 1 ]]; then
  products="$folder/build/Build/Products"
  E23_ONLY=worker "$here/measure.sh" mac "$products/Debug/E23.app" "$OUT/worker-mac"
  E23_ONLY=worker "$here/measure.sh" sim "$products/Debug-iphonesimulator/E23.app" "$OUT/worker-sim" "$number"
  node "$here/judge.ts" "$OUT/worker-mac" "$OUT/worker-sim" | grep -E '^#|worker' | tee "$OUT/verdict-worker.txt"
fi
touch "$folder/phone.log" "$folder/mac.log"
tail -n +1 -F "$folder/phone.log" "$folder/mac.log" & shows=$!
began=$SECONDS
"$folder/E23.command"
kill $shows
echo "the sitting took $((SECONDS - began)) s, the simulator and the Mac one after the other"
cp -R "$folder/phone" "$folder/mac" "$folder"/*.log "$folder/result.txt" "$OUT/"
cut -c1-400 "$folder/result.txt"
[[ -s "$folder/result.txt" ]] || bad=1
xcrun simctl delete "$number"
exit $bad
