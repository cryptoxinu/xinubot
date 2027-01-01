#!/bin/bash
# pnpm ios:device-build [--install]
#
# The app for the registered phones of the owner, without TestFlight. It runs on the owner's own Mac only: the names,
# the profiles and the phones stand in an ignored file there (see Config/Identity.xcconfig).
set -euo pipefail
if [ -n "${CI:-}" ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "This runs on the Mac of the owner, never in CI." >&2
  exit 1
fi
cd "$(dirname "$0")/../../.."
names=apps/ios/Config/Identity.local.xcconfig
if [ ! -f "$names" ]; then
  echo "Write $names first. apps/ios/Config/Identity.xcconfig says what belongs into it." >&2
  exit 1
fi

out=dist/phone
# The parts outside the app need profiles of their own, which this Mac may not have.
surfaces=YES
for profile in XINU_SHARE_PROFILE XINU_WIDGETS_PROFILE; do
  grep -qE "^$profile[[:space:]]*=[[:space:]]*[^[:space:]]" "$names" || surfaces=NO
done
watch=NO
if grep -qE '^XINU_WATCH_PROFILE[[:space:]]*=[[:space:]]*[^[:space:]]' "$names"; then watch=YES; fi
# The door for the app Passwords is in it only where its profile is there, which is for trial E12.
transfer=NO
grep -qE "^XINU_CREDENTIALS_PROFILE[[:space:]]*=[[:space:]]*[^[:space:]]" "$names" && transfer=YES
XINU_SURFACES="$surfaces" XINU_WATCH="$watch" XINU_TRANSFER="$transfer" node tools/src/xcode-generate.ts
apps/ios/Tools/archive.sh release-testing "$out"
echo "The app is in $out."

if [ "${1:-}" = --install ]; then
  devices="$(sed -n 's/^XINU_DEVICES[[:space:]]*=[[:space:]]*//p' "$names" | tail -n 1)"
  [ -n "$devices" ] || { echo "XINU_DEVICES is missing in $names" >&2; exit 1; }
  count=0
  for device in $devices; do
    count=$((count + 1))
    # Its answers name the phone, so they are not shown.
    if xcrun devicectl device install app --device "$device" "$out/Xinu Bot.ipa" >/dev/null 2>&1; then
      echo "Phone $count has it."
    else
      echo "Phone $count did not take it. Unlock it and connect it to this Mac." >&2
      exit 1
    fi
  done
fi
