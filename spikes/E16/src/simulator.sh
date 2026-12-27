#!/bin/zsh
# Builds the viewer for the simulator, starts one, runs the parts of `lab.ts` that show on it, and takes it away again.
# simulator.sh [scratch folder]
set -eu
here=${0:A:h}
scratch=$(mktemp -d "${1:-${RUNNER_TEMP:-$TMPDIR}}/e16-sim.XXXXXX")
device=''
trap '[[ -z "$device" ]] || xcrun simctl delete "$device"; rm -rf "$scratch"' EXIT
app="$scratch/Viewer.app"; mkdir "$app"
xcrun --sdk iphonesimulator swiftc -O -swift-version 6 -parse-as-library -target "$(uname -m)-apple-ios26.0-simulator" \
  "$here/../ios/Viewer.swift" -o "$app/Viewer"
cat > "$app/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.spike.e16</string><key>CFBundleExecutable</key><string>Viewer</string>
<key>CFBundleName</key><string>Viewer</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string>
<key>LSRequiresIPhoneOS</key><true/><key>MinimumOSVersion</key><string>26.0</string><key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
</dict></plist>
P
codesign -s - --force "$app"
device=$(xcrun simctl create e16-viewer "${SIM_DEVICE:-iPhone 17}")
xcrun simctl boot "$device"; xcrun simctl bootstatus "$device" >/dev/null
xcrun simctl install "$device" "$app"
E16_DEVICE=$device node "$here/lab.ts" phone
