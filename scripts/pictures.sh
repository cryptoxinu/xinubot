#!/bin/bash
# Makes the pictures of the README from the iPhone app with its invented data:
#
#   scripts/pictures.sh <folder>
#
# It needs macOS with the Xcode of `.github/workflows/mac.yml`, and `pnpm install` before it. Nothing connects anywhere:
# a debug build of the app brings its own invented Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?usage: scripts/pictures.sh <folder>}"
mkdir -p "$out"
os="${SIM_OS:-27.2}"
app=dev.example.xinubot.phone
build="$(mktemp -d)"
phone=''
clean() {
  [[ -z "$phone" ]] || xcrun simctl delete "$phone" || true
  rm -rf "$build"
}
trap clean EXIT

pnpm xcode:generate
xcodebuild build -quiet -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$build" \
  CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO

phone="$(xcrun simctl create pictures 'iPhone 17' "com.apple.CoreSimulator.SimRuntime.iOS-${os//./-}")"
xcrun simctl boot "$phone"
xcrun simctl bootstatus "$phone" -b
xcrun simctl status_bar "$phone" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3
xcrun simctl install "$phone" "$build/Build/Products/Debug-iphonesimulator/Xinu Bot.app"

# <name of the picture> <where the app opens>
pages='bots -
talk poppy
approval sign.poppy
inbox inbox'
for look in light dark; do
  [[ $look == dark ]] && dark=1 || dark=0
  xcrun simctl ui "$phone" appearance "$look"
  while read -r name opens; do
    [[ $opens == - ]] && opens=''
    xcrun simctl terminate "$phone" "$app" 2>/dev/null || true
    SIMCTL_CHILD_XINU_DEMO=talks SIMCTL_CHILD_XINU_FACTS=0 SIMCTL_CHILD_XINU_STILL=1 \
      SIMCTL_CHILD_XINU_DARK=$dark SIMCTL_CHILD_XINU_OPEN="$opens" xcrun simctl launch "$phone" "$app" </dev/null
    # The page slides in and its data arrives as from a real Mac.
    sleep 8
    xcrun simctl io "$phone" screenshot "$out/$name-$look.png" </dev/null
    # A third of the pixels is enough for a page on the web.
    sips --resampleWidth 402 "$out/$name-$look.png" >/dev/null
    # What stands beside the picture in the file goes: `check:leaks` takes no picture that carries text.
    node -e '
      const { readFileSync, writeFileSync } = require("node:fs");
      const from = readFileSync(process.argv[1]);
      const parts = [from.subarray(0, 8)];
      for (let at = 8; at < from.length; ) {
        const end = at + 12 + from.readUInt32BE(at);
        if (!["eXIf", "iTXt", "tEXt", "zTXt"].includes(from.toString("latin1", at + 4, at + 8))) parts.push(from.subarray(at, end));
        at = end;
      }
      writeFileSync(process.argv[1], Buffer.concat(parts));
    ' "$out/$name-$look.png"
  done <<<"$pages"
done
ls -l "$out"
