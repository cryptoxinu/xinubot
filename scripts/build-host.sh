#!/bin/bash
# build-host.sh <folder> [version] [build number]: builds the release of Xinu Host as <folder>/Xinu Host.app, with the
# daemon and the embedder of memory in it and without a signature, and checks that every file is there and no other.
# It knows no name of the builder and needs none: tools/src/host-app.ts writes them in when it signs. It needs Xcode, the
# packages of this repository and the project that `pnpm xcode:generate` writes.
set -euo pipefail
out="${1:?usage: build-host.sh <folder> [version] [build number]}"
cd "$(dirname "$0")/.."
if [ -e apps/mac/Config/Identity.local.xcconfig ]; then
  echo "build-host: Identity.local.xcconfig is there, and this build must not know who signs it" >&2
  exit 1
fi
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcodebuild build -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath "$work" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO \
  MARKETING_VERSION="${2:-0.0.0}" CURRENT_PROJECT_VERSION="${3:-1}" -quiet
app="$out/Xinu Host.app"
rm -rf "$app"
ditto "$work/Build/Products/Release/Xinu Host.app" "$app"
node tools/src/build.ts --release
node tools/src/host-app.ts bundle "$app"
node tools/src/host-app.ts check "$app"
# The runtime of the app runs the daemon of the app, and it is a release of this commit.
daemon="$app/Contents/Resources/daemon"
said="$(env -i "$daemon/xinud" --disable-sigusr1 "$daemon/xinud.mjs" --version)"
echo "$said"
if [[ $said != *" release $(git rev-parse HEAD)" ]]; then
  echo "build-host: that is no release of this commit" >&2
  git status --short >&2
  exit 1
fi
