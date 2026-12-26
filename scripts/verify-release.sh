#!/bin/bash
# Is this image a release of Xinu Bot? It checks a disk image of Xinu Host or of the Mac chat app and names the first
# check that fails. Exit 0 only when every check passed.
#
#   scripts/verify-release.sh <disk image> [release.json]
#
# Without a second path, release.json lies beside the image. So does <disk image>.sigstore.json, the proof of where it was
# built; without that file GitHub is asked, and somebody has to be logged in to it. The names of the builder come from
# apps/mac/Config/Identity.local.xcconfig: XINU_TEAM, XINU_PREFIX and XINU_REPOSITORY (owner/name).
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
CODESIGN=/usr/bin/codesign
GH=/opt/homebrew/bin/gh
# The kit for the install brings its own.
KIT_GH="$(cd "$(dirname "$0")/.." && pwd)/bin/gh"
if [ -x "$KIT_GH" ]; then GH=$KIT_GH; fi
IDENTITY="$(cd "$(dirname "$0")/.." && pwd)/apps/mac/Config/Identity.local.xcconfig"

fail() {
  echo "verify-release: $1: $2" >&2
  exit 1
}
setting() { sed -nE "s#^$1[[:space:]]*=[[:space:]]*([A-Za-z0-9./_-]+)[[:space:]]*\$#\\1#p" "$IDENTITY" | tail -1; }

[ $# -ge 1 ] && [ $# -le 2 ] || fail usage "verify-release.sh <disk image> [release.json]"
[ -f "$IDENTITY" ] || fail names "$IDENTITY is missing"
team=$(setting XINU_TEAM)
prefix=$(setting XINU_PREFIX)
repository=$(setting XINU_REPOSITORY)
[ -n "$team" ] && [ -n "$prefix" ] && [ -n "$repository" ] || fail names "XINU_TEAM, XINU_PREFIX or XINU_REPOSITORY is not set"

image=$1
if [ -d "$image" ]; then
  fail image "this is a folder. Only the disk image of a release has a digest and a provenance"
fi
[ -f "$image" ] || fail image "there is no such file"
release=${2:-"$(dirname "$image")/release.json"}
[ -f "$release" ] || fail digest "release.json is missing"

entry() { plutil -extract "$1.$2" raw -o - "$release" 2>/dev/null || true; }

# The digest comes first, so that nothing is opened that release.json does not know.
digest=$(shasum -a 256 "$image" | cut -d ' ' -f 1)
app=
for name in host clientMac; do
  if [ "$(entry "$name" sha256)" = "$digest" ]; then app=$name; fi
done
[ -n "$app" ] || fail digest "the image is not the one in release.json"
case $app in
  host) id="$prefix.host" file='Xinu Host.app' ;;
  clientMac) id="$prefix.client" file='Xinu Bot.app' ;;
esac
[ "$(entry "$app" bundleId)" = "$id" ] || fail bundle-id "release.json names another app"

commit=$(entry "$app" commit)
[[ $commit =~ ^[0-9a-f]{40}$ ]] || fail provenance "release.json names no commit"
proof=()
[ ! -f "$image.sigstore.json" ] || proof=(--bundle "$image.sigstore.json")
"$GH" attestation verify "$image" ${proof[@]+"${proof[@]}"} --repo "$repository" --source-digest "$commit" \
  --signer-workflow "$repository/.github/workflows/release-mac.yml" >/dev/null 2>&1 ||
  fail provenance "the image was not built by the release workflow from that commit"

mount=$(mktemp -d)
trap 'hdiutil detach -quiet "$mount" 2>/dev/null || true; rmdir "$mount" 2>/dev/null || true' EXIT
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image" || fail image "it does not open"
path="$mount/$file"
[ -d "$path" ] && [ ! -L "$path" ] || fail bundle-id "the image does not hold $file"
[ "$(plutil -extract CFBundleIdentifier raw -o - "$path/Contents/Info.plist" 2>/dev/null)" = "$id" ] ||
  fail bundle-id "the app in the image is another one"

"$CODESIGN" --verify --strict --deep "$path" 2>/dev/null || fail signature "it is not signed, or it was changed"
# Signed with a Developer ID certificate of this team, and with this identifier.
developer='anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
developer+=' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
"$CODESIGN" --verify -R="$developer and certificate leaf[subject.OU] = \"$team\" and identifier \"$id\"" "$path" \
  2>/dev/null || fail team "it is signed by another team, or not for release"
"$CODESIGN" --verify --check-notarization -R=notarized "$path" 2>/dev/null || fail notarisation "Apple did not notarise it"

for pair in version:CFBundleShortVersionString build:CFBundleVersion; do
  [ "$(entry "$app" "${pair%%:*}")" = "$(plutil -extract "${pair##*:}" raw -o - "$path/Contents/Info.plist")" ] ||
    fail version "the app has another ${pair%%:*} than release.json"
done
echo "verify-release: $file, version $(entry "$app" version): every check passed"
