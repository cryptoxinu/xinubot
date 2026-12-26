#!/bin/bash
# archive.sh <app-store-connect|release-testing> <folder>
#
# Builds the phone's app for a release, signs it and leaves "Xinu Bot.ipa" in the folder. The names come from
# Config/Identity.local.xcconfig, the certificate from the keychain, and both provisioning profiles have to be
# installed. What Xcode says goes into a file, because it is full of names; only errors are shown, without them.
set -euo pipefail
cd "$(dirname "$0")/../../.."
method="$1"
mkdir -p "$2"
out="$(cd "$2" && pwd)"

names=apps/ios/Config/Identity.local.xcconfig
value() { sed -n "s/^$1[[:space:]]*=[[:space:]]*//p" "$names" 2>/dev/null | tail -n 1; }
for name in XINU_TEAM XINU_PREFIX XINU_PHONE_PROFILE XINU_NOTICES_PROFILE; do
  if [ -z "$(value "$name")" ]; then
    echo "$name is missing in $names" >&2
    exit 1
  fi
done
team="$(value XINU_TEAM)"
prefix="$(value XINU_PREFIX)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cat >"$work/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>method</key><string>$method</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>manual</string>
  <key>teamID</key><string>$team</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>provisioningProfiles</key><dict>
    <key>$prefix.phone</key><string>$(value XINU_PHONE_PROFILE)</string>
    <key>$prefix.phone.notices</key><string>$(value XINU_NOTICES_PROFILE)</string>
  </dict>
</dict></plist>
PLIST

xcode() {
  if ! xcodebuild "$@" >"$work/log" 2>&1; then
    grep -E 'error:' "$work/log" | sort -u | head -n 40 |
      sed -e "s/$team/<team>/g" -e "s/$prefix/<prefix>/g" >&2 || true
    echo "xcodebuild $1 failed" >&2
    exit 1
  fi
}

xcode archive -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$work/phone.xcarchive" -derivedDataPath "$work/build" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY='Apple Distribution' DEVELOPMENT_TEAM="$team" \
  XINU_PUSH_ENVIRONMENT=production XINU_MADE_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  MARKETING_VERSION="${XINU_VERSION:-0.1.0}" CURRENT_PROJECT_VERSION="${XINU_BUILD:-$(date -u +%Y%m%d.%H%M)}"
xcode -exportArchive -archivePath "$work/phone.xcarchive" -exportOptionsPlist "$work/export.plist" \
  -exportPath "$work/export"

ipa="$(find "$work/export" -name '*.ipa' | head -n 1)"
[ -n "$ipa" ] || { echo "Xcode exported no app" >&2; exit 1; }
cp "$ipa" "$out/Xinu Bot.ipa"
echo "$(shasum -a 256 "$out/Xinu Bot.ipa" | cut -d ' ' -f 1)  Xinu Bot.ipa"
