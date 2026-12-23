#!/bin/bash
# Installs Xinu Host or the Mac chat app from the disk image of a release, at its one place. The image is checked before
# anything is replaced, for a first install, a second one and an update alike.
#
# An administrator runs it. The app then belongs to root, so the standard account that Xinu Bot runs in cannot change it.
#
#   scripts/install-mac.sh <disk image> [release.json]
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
APPLICATIONS=/Applications
SUDO=/usr/bin/sudo
PGREP=/usr/bin/pgrep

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
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"; [ -z "$new" ] || "$SUDO" /bin/rm -rf "$new"' EXIT
cp "$1" "$work/image.dmg"
cp "${2:-"$(dirname "$1")/release.json"}" "$work/release.json" || fail "release.json is missing"
"$here/verify-release.sh" "$work/image.dmg" "$work/release.json" || fail "nothing was installed"

mkdir "$work/mount"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$work/mount" "$work/image.dmg"
if [ -d "$work/mount/Xinu Host.app" ]; then name='Xinu Host'; else name='Xinu Bot'; fi
# Every account of this Mac opens the one copy in the Applications folder.
if "$PGREP" -qx "$name"; then fail "$name is open, here or under another account. Quit it first"; fi

target="$APPLICATIONS/$name.app"
[ ! -L "$target" ] || fail "$target is a link"
echo "install-mac: every check passed. Putting $name in place needs an administrator"
"$SUDO" -v || fail "this account is not an administrator. Run it in one that is; nothing was installed"
new="$APPLICATIONS/.$name.new"
old="$APPLICATIONS/.$name.old"
# Left by an install that was cut off: the old app is put back first.
if [ -d "$old" ] && [ ! -d "$target" ]; then "$SUDO" /bin/mv "$old" "$target"; fi
"$SUDO" /bin/rm -rf "$new" "$old"
"$SUDO" /usr/bin/ditto "$work/mount/$name.app" "$new"
"$SUDO" /usr/sbin/chown -R root:wheel "$new"
"$SUDO" /bin/chmod -R go-w "$new"
if [ -d "$target" ]; then "$SUDO" /bin/mv "$target" "$old"; fi
if ! "$SUDO" /bin/mv "$new" "$target"; then
  if [ -d "$old" ]; then "$SUDO" /bin/mv "$old" "$target"; fi
  fail "$name could not be put in place"
fi
new=
"$SUDO" /bin/rm -rf "$old"
if [ "$name" = 'Xinu Host' ]; then
  echo "install-mac: Xinu Host is installed. Log in to the standard account made for it and open it there"
else
  echo "install-mac: $name is installed. Open it from the Applications folder"
fi
