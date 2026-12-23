#!/bin/bash
# Installs Xinu Host or the Mac chat app from the disk image of a release, at its one place. The image is checked before
# anything is replaced, for a first install, a second one and an update alike.
#
#   scripts/install-mac.sh <disk image> [release.json]
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
APPLICATIONS=/Applications

here=$(cd "$(dirname "$0")" && pwd)
fail() {
  echo "install-mac: $1" >&2
  exit 1
}
[ $# -ge 1 ] && [ $# -le 2 ] || fail "usage: install-mac.sh <disk image> [release.json]"
[ -f "$1" ] || fail "there is no such image"

# Everything below works on a copy, so that the image cannot change between the check and the install.
work=$(mktemp -d)
new=
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"; [ -z "$new" ] || rm -rf "$new"' EXIT
cp "$1" "$work/image.dmg"
cp "${2:-"$(dirname "$1")/release.json"}" "$work/release.json" || fail "release.json is missing"
"$here/verify-release.sh" "$work/image.dmg" "$work/release.json" || fail "nothing was installed"

mkdir "$work/mount"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$work/mount" "$work/image.dmg"
if [ -d "$work/mount/Xinu Host.app" ]; then name='Xinu Host'; else name='Xinu Bot'; fi
# Every account of this Mac opens the one copy in the Applications folder.
if pgrep -qx "$name"; then fail "$name is open, here or under another account. Quit it first"; fi

target="$APPLICATIONS/$name.app"
[ ! -L "$target" ] || fail "$target is a link"
[ ! -d "$target" ] || [ -O "$target" ] || fail "$name was installed by another account. Update it there"
new="$APPLICATIONS/.$name.new"
old="$APPLICATIONS/.$name.old"
# Left by an install that was cut off: the old app is put back first.
if [ -d "$old" ] && [ ! -d "$target" ]; then mv "$old" "$target"; fi
rm -rf "$new" "$old"
ditto "$work/mount/$name.app" "$new"
if [ -d "$target" ]; then mv "$target" "$old"; fi
if ! mv "$new" "$target"; then
  if [ -d "$old" ]; then mv "$old" "$target"; fi
  fail "$name could not be put in place"
fi
new=
rm -rf "$old"
echo "install-mac: $name is installed. Open it from the Applications folder"
