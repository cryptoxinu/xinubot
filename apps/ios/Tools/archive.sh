#!/bin/bash
# archive.sh <app-store-connect|release-testing> <folder>
#
# Builds the phone's app for a release, signs it and leaves "Xinu Bot.ipa" in the folder. The names come from
# Config/Identity.local.xcconfig, the certificate from the keychain, and both provisioning profiles have to be
# installed. What Xcode says goes into a file, because it is full of names; only errors are shown, without them. The log
# of a workflow is public, and names can stand in any words, so there it says only what kind of error it was.
set -euo pipefail
cd "$(dirname "$0")/../../.."
method="$1"
mkdir -p "$2"
out="$(cd "$2" && pwd)"

names=apps/ios/Config/Identity.local.xcconfig
value() { sed -n "s/^$1[[:space:]]*=[[:space:]]*//p" "$names" 2>/dev/null | tail -n 1; }
needed=(XINU_TEAM XINU_PREFIX XINU_PHONE_PROFILE XINU_NOTICES_PROFILE)
# Whether the project has the parts of `surfaces.yml`.
more=''
if grep -qs 'XinuShare\.appex' apps/ios/XinuPhone.xcodeproj/project.pbxproj; then
  more=yes
  needed+=(XINU_SHARE_PROFILE XINU_WIDGETS_PROFILE)
fi
# And whether it has the app for the Watch, of `watch.yml`.
watch=''
if grep -qs 'XinuWatch\.app' apps/ios/XinuPhone.xcodeproj/project.pbxproj; then
  watch=yes
  needed+=(XINU_WATCH_PROFILE)
fi
# The same for `transfer.yml`, which is in a build for trial E12 alone.
door=''
if grep -qs 'XinuCredentials\.appex' apps/ios/XinuPhone.xcodeproj/project.pbxproj; then
  door=yes
  needed+=(XINU_CREDENTIALS_PROFILE)
fi
for name in "${needed[@]}"; do
  if [ -z "$(value "$name")" ]; then
    echo "$name is missing in $names" >&2
    exit 1
  fi
done
team="$(value XINU_TEAM)"
prefix="$(value XINU_PREFIX)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

internal=''
if [ "$method" = app-store-connect ]; then internal='<key>testFlightInternalTestingOnly</key><true/>'; fi
outside=''
if [ -n "$more" ]; then
  outside="<key>$prefix.phone.share</key><string>$(value XINU_SHARE_PROFILE)</string>"
  outside+="<key>$prefix.phone.widgets</key><string>$(value XINU_WIDGETS_PROFILE)</string>"
fi
if [ -n "$watch" ]; then
  outside+="<key>$prefix.phone.watchkitapp</key><string>$(value XINU_WATCH_PROFILE)</string>"
fi
if [ -n "$door" ]; then
  outside+="<key>$prefix.phone.credentials</key><string>$(value XINU_CREDENTIALS_PROFILE)</string>"
fi
cat >"$work/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>method</key><string>$method</string>
  $internal
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>manual</string>
  <key>teamID</key><string>$team</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>provisioningProfiles</key><dict>
    <key>$prefix.phone</key><string>$(value XINU_PHONE_PROFILE)</string>
    <key>$prefix.phone.notices</key><string>$(value XINU_NOTICES_PROFILE)</string>
    $outside
  </dict>
</dict></plist>
PLIST

errors() {
  local said name kind words
  said="$(grep -E 'error:' "$work/log" | sort -u | head -n 40)" || return 0
  if [ -z "${CI:-}${GITHUB_ACTIONS:-}" ]; then
    said="${said//"$team"/<team>}"
    said="${said//"$prefix"/<prefix>}"
    for name in "${needed[@]:2}"; do
      name="$(value "$name")"
      said="${said//"$name"/<profile>}"
    done
    printf '%s\n' "$said"
    return 0
  fi
  while IFS=';' read -r kind words; do
    if grep -qiE "$kind" <<<"$said"; then echo "error: $words"; fi
  done <<'KINDS'
no profiles? (for|matching)|requires a provisioning profile;a provisioning profile is missing
profile.*doesn.t (include|support|match);a provisioning profile does not fit the app or its certificate
no .*signing certificate|no certificate;the certificate is missing
has expired;a certificate or a profile has expired
errsec;the keychain did not give the key
KINDS
  # Our own files are public already.
  grep -oE 'apps/[A-Za-z0-9_/.+-]+\.swift:[0-9]+' <<<"$said" | sort -u | sed 's/^/error in /' || true
}

xcode() {
  if ! xcodebuild "$@" >"$work/log" 2>&1; then
    errors >&2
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
