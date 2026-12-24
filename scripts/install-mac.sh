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
# Two folders of one volume change places in one step, so there is no moment without an app. RENAME_SWAP is 2.
SWAP='function run(argv) {
  ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]);
  if ($.renamex_np(argv[0], argv[1], 2) !== 0) throw new Error("the volume cannot exchange two folders");
}'

here=$(cd "$(dirname "$0")" && pwd)
fail() {
  echo "install-mac: $1" >&2
  exit 1
}
[ $# -ge 1 ] && [ $# -le 2 ] || fail "usage: install-mac.sh <disk image> [release.json]"
administrator() {
  "$SUDO" -v || fail "this account is not an administrator. Run it in one that is; $1"
}
# An open app is never replaced, and neither is one that may be open: only the clear answer "no such process" counts.
closed() {
  local answer=0
  "$PGREP" -qx "$1" || answer=$?
  case $answer in
    0) fail "$1 is open, here or under another account. Quit it first" ;;
    1) ;;
    *) fail "it is not known whether $1 is open. Nothing was replaced" ;;
  esac
}

# One install at a time, whoever runs it. The lock ends with this process, however it ends.
exec 9<"$APPLICATIONS"
/usr/bin/lockf -s -t 0 9 || fail "another install is running. Wait until it has ended"

# An app that an install left aside goes back to its place before anything else, with or without a good image.
for name in 'Xinu Host' 'Xinu Bot'; do
  target="$APPLICATIONS/$name.app"
  aside="$APPLICATIONS/.$name.old"
  if [ -d "$aside" ] && [ ! -L "$aside" ] && [ ! -e "$target" ] && [ ! -L "$target" ]; then
    administrator "$name is still missing from its place"
    "$SUDO" /bin/mv "$aside" "$target"
    echo "install-mac: $name is back at its place, as an earlier install did not finish"
  fi
done

[ -f "$1" ] || fail "there is no such image"

# Everything below works on a copy, so that the image cannot change between the check and the install.
work=$(mktemp -d)
new=
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"; [ -z "$new" ] || "$SUDO" /bin/rm -rf "$new"' EXIT
cp "$1" "$work/image.dmg"
cp "${2:-"$(dirname "$1")/release.json"}" "$work/release.json" || fail "release.json is missing"
"$here/verify-release.sh" "$work/image.dmg" "$work/release.json" || fail "nothing was installed"

mkdir "$work/mount"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$work/mount" "$work/image.dmg" 9<&-
if [ -d "$work/mount/Xinu Host.app" ]; then name='Xinu Host'; else name='Xinu Bot'; fi
# Every account of this Mac opens the one copy in the Applications folder.
closed "$name"

target="$APPLICATIONS/$name.app"
[ ! -L "$target" ] || fail "$target is a link"
echo "install-mac: every check passed. Putting $name in place needs an administrator"
administrator "nothing was installed"
new="$APPLICATIONS/.$name.new"
"$SUDO" /bin/rm -rf "$new"
"$SUDO" /usr/bin/ditto "$work/mount/$name.app" "$new"
"$SUDO" /usr/sbin/chown -R root:wheel "$new"
"$SUDO" /bin/chmod -R go-w "$new"
# The question for the password may have stood there for a long time, so it is asked again.
closed "$name"
if [ -d "$target" ]; then
  # The app that worked until now goes to the other place and is removed only after this.
  "$SUDO" /usr/bin/osascript -l JavaScript -e "$SWAP" "$new" "$target" >/dev/null || fail "$name could not be put in place. The app that was there still is"
else
  "$SUDO" /bin/mv "$new" "$target" || fail "$name could not be put in place"
fi
"$SUDO" /bin/rm -rf "$new" "$APPLICATIONS/.$name.old"
new=
if [ "$name" = 'Xinu Host' ]; then
  echo "install-mac: Xinu Host is installed. Log in to the standard account made for it and open it there"
else
  echo "install-mac: $name is installed. Open it from the Applications folder"
fi
