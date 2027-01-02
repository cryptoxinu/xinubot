#!/bin/bash
# build-client.sh <folder> [version] [build number]: builds the release of the chat app for the Mac as <folder>/Xinu Bot.app,
# without a signature, and checks that nothing is in it that is only for tests. Like build-host.sh it knows no name of the
# builder: tools/src/client-app.ts writes them in when it signs. It needs Xcode and the project that `pnpm xcode:generate`
# writes. Without a signature the app does not start: it runs only as it was signed.
set -euo pipefail
out="${1:?usage: build-client.sh <folder> [version] [build number]}"
cd "$(dirname "$0")/.."
if [ -e apps/mac/Config/Identity.local.xcconfig ]; then
  echo "build-client: Identity.local.xcconfig is there, and this build must not know who signs it" >&2
  exit 1
fi
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcodebuild build -project apps/mac-client/XinuMac.xcodeproj -scheme XinuMac -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath "$work" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO \
  MARKETING_VERSION="${2:-0.0.0}" CURRENT_PROJECT_VERSION="${3:-1}" -quiet
app="$out/Xinu Bot.app"
rm -rf "$app"
ditto "$work/Build/Products/Release/Xinu Bot.app" "$app"
node tools/src/client-app.ts check "$app"
