#!/bin/bash
# Installs Xinu Host or the Mac chat app from the disk image of a release, at its place. The image is checked before
# anything is replaced, for a first install, a second one and an update alike.
#
# An administrator runs it. The app then belongs to root, so the standard account that Xinu Bot runs in cannot change it.
#
#   scripts/install-mac.sh [--folder <name>] [--account <name>] <disk image> [release.json]
#   scripts/install-mac.sh --remove <account>
#
# With --folder it goes into that folder of the Applications folder, for a second installation on this Mac. The folder
# belongs to root as well, and only the copy in it is replaced.
#
# With --account it also installs xinu-place, the small program of root that puts later builds of Xinu Host in place when
# the owner has signed for them in an app. It serves the account of that name and no other. Without it every update needs
# this script and an administrator. One app belongs to one account.
#
# --remove takes that program away again, with its job and its folder. The app and the data of the account stay. An account
# that is no longer on this Mac is given by its number, which "ls /Library/LaunchDaemons" shows at the end of the name.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
APPLICATIONS=/Applications
# The account that a folder with a copy of its own belongs to.
ROOT=0
SUDO=/usr/bin/sudo
PGREP=/usr/bin/pgrep
LAUNCHCTL=/bin/launchctl
LIBRARY=/Library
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
administrator() {
  "$SUDO" -v || fail "this account is not an administrator. Run it in one that is; $1"
}
usage='usage: install-mac.sh [--folder <name>] [--account <name>] <disk image> [release.json]
       install-mac.sh --remove <account>'
place=$APPLICATIONS
account=
removed=
tools="$LIBRARY/PrivilegedHelperTools"
jobs="$LIBRARY/LaunchDaemons"
support="$LIBRARY/Application Support"
while [[ ${1-} == --* ]]; do
  [ $# -ge 2 ] || fail "$usage"
  case $1 in
    --folder)
      one='^[A-Za-z0-9][A-Za-z0-9 ._-]*$'
      [[ $2 =~ $one && $2 != *.[aA][pP][pP] ]] || fail "--folder takes the name of one folder in the Applications folder"
      place="$APPLICATIONS/$2"
      ;;
    --account)
      [[ $2 =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] && account=$(id -u "$2" 2>/dev/null) || fail "there is no account $2"
      [ "$account" -ge 500 ] || fail "$2 is an account of macOS, and Xinu Bot does not run in it"
      ;;
    --remove)
      if [[ $2 =~ ^[0-9]+$ ]]; then
        removed=$2
      else
        [[ $2 =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] && removed=$(id -u "$2" 2>/dev/null) || fail "there is no account $2. One that is gone is given by its number"
      fi
      ;;
    *) fail "$usage" ;;
  esac
  shift 2
done
# One word of the job that starts a program of ours, or nothing when it is a job of somebody else.
word() {
  local label
  label=$(basename "$1" .plist)
  [ "$(plutil -extract ProgramArguments.0 raw -o - "$1" 2>/dev/null)" = "$tools/$label" ] || return 0
  [ "$(plutil -extract ProgramArguments.1 raw -o - "$1" 2>/dev/null)" = --app ] || return 0
  [ "$(plutil -extract ProgramArguments.6 raw -o - "$1" 2>/dev/null)" = "$support/$label" ] || return 0
  plutil -extract "ProgramArguments.$2" raw -o - "$1"
}
if [ -n "$removed" ]; then
  [ $# -eq 0 ] && [ "$place" = "$APPLICATIONS" ] && [ -z "$account" ] || fail "$usage"
  exec 9<"$APPLICATIONS"
  /usr/bin/lockf -s -t 0 9 || fail "another install is running. Wait until it has ended"
  found=
  for job in "$jobs"/*."$removed".plist; do
    [ -f "$job" ] && [ ! -L "$job" ] && [ "$(word "$job" 4)" = "$removed" ] || continue
    label=$(basename "$job" .plist)
    app=$(word "$job" 2)
    [ -n "$found" ] || administrator "nothing was removed"
    found=$app
    "$SUDO" "$LAUNCHCTL" bootout "system/$label" 2>/dev/null || true
    # The job last: until it is gone this can be run again and finds the rest.
    "$SUDO" /bin/rm -rf "$support/$label" && "$SUDO" /bin/rm -f "$tools/$label" "$tools/$label.new" &&
      "$SUDO" /bin/rm -f "$job" || fail "$label could not be removed whole. Run this again"
    echo "install-mac: removed what put later builds of $app in place. The app stays, and each update of it needs this script again"
  done
  [ -n "$found" ] || fail "nothing of Xinu Host is there for account $removed"
  exit 0
fi
[ $# -ge 1 ] && [ $# -le 2 ] || fail "$usage"
# Only for a folder that root alone can change.
held() {
  local place=$1 owner mode list
  [ ! -L "$place" ] || fail "$place is a link"
  [ -d "$place" ] || fail "$place is not a folder"
  read -r owner mode < <(stat -f '%u %Lp' "$place") || fail "$place could not be read"
  list=$(ls -lde "$place") || fail "$place could not be read"
  if [ "$owner" != "$ROOT" ] || [ $((8#$mode & 8#22)) -ne 0 ] || [[ $list == *' allow '* ]]; then
    fail "others may change $place. Nothing was installed. Take another name, or let root own it"
  fi
}
# Two programs of root for one app would undo each other's updates.
alone() {
  local job of
  for job in "$jobs"/*.plist; do
    [ -f "$job" ] && [ "$(word "$job" 2)" = "$1" ] || continue
    of=$(word "$job" 4)
    [ "$of" = "$account" ] || fail "$1 belongs to account $of already. Give this one a copy of its own with --folder, or run install-mac.sh --remove $of first. Nothing was installed"
  done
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

if [ "$place" != "$APPLICATIONS" ] && { [ -e "$place" ] || [ -L "$place" ]; }; then held "$place"; fi

# An app that an install left aside goes back to its place before anything else, with or without a good image.
for name in 'Xinu Host' 'Xinu Bot'; do
  target="$place/$name.app"
  aside="$place/.$name.old"
  if [ -d "$aside" ] && [ ! -L "$aside" ] && [ ! -e "$target" ] && [ ! -L "$target" ]; then
    administrator "$name is still missing from its place"
    "$SUDO" /bin/mv "$aside" "$target"
    echo "install-mac: $name is back at its place, as an earlier install did not finish"
  fi
done

[ -f "$1" ] || fail "there is no such image"

# Everything below works on a copy, so that the image cannot change between the check and the install.
# Without a name of its own mktemp takes the folder of this account on the disk of macOS, whatever TMPDIR says. It has
# to: an outside disk that ignores ownership keeps nobody out, and macOS opens no image in a folder there.
work=$(mktemp -d)
new=
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"; [ -z "$new" ] || "$SUDO" /bin/rm -rf "$new"' EXIT
cp "$1" "$work/image.dmg"
cp "${2:-"$(dirname "$1")/release.json"}" "$work/release.json" || fail "release.json is missing"
"$here/verify-release.sh" "$work/image.dmg" "$work/release.json" || fail "nothing was installed"

mkdir "$work/mount"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$work/mount" "$work/image.dmg" 9<&- || fail "the image does not open. Nothing was installed"
if [ -d "$work/mount/Xinu Host.app" ]; then name='Xinu Host'; else name='Xinu Bot'; fi
[ -z "$account" ] || [ -x "$work/mount/$name.app/Contents/MacOS/xinu-place" ] ||
  fail "this image has no program that puts builds in place, so it takes no --account. Nothing was installed"
# Any copy of it counts, as the paths of the programs of another account are not told to everybody.
closed "$name"

target="$place/$name.app"
[ ! -L "$target" ] || fail "$target is a link"
[ -z "$account" ] || alone "$target"
echo "install-mac: every check passed. Putting $name in place needs an administrator"
administrator "nothing was installed"
if [ ! -d "$place" ]; then
  "$SUDO" /bin/mkdir -m 755 "$place"
  "$SUDO" /bin/chmod -N "$place"
  "$SUDO" /usr/sbin/chown root:wheel "$place"
fi
[ "$place" = "$APPLICATIONS" ] || held "$place"
[ -z "$account" ] || [ ! -e "$tools" ] || held "$tools"
new="$place/.$name.new"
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
"$SUDO" /bin/rm -rf "$new" "$place/.$name.old"
new=
# The program of root lies outside of the app, so an update never replaces what is replacing it.
placer() {
  local id label
  id=$(plutil -extract XinuPlaceId raw -o - "$target/Contents/Info.plist") || return 1
  [[ $id =~ ^[A-Za-z0-9.-]+$ ]] || return 1
  label="$id.$account"
  [ -d "$tools" ] || "$SUDO" /bin/mkdir -m 755 "$tools" || return 1
  "$SUDO" /bin/cp "$target/Contents/MacOS/xinu-place" "$tools/$label.new" || return 1
  "$SUDO" /usr/sbin/chown root:wheel "$tools/$label.new" || return 1
  "$SUDO" /bin/chmod 755 "$tools/$label.new" || return 1
  if [ ! -d "$support/$label" ]; then "$SUDO" /bin/mkdir -m 700 "$support/$label" || return 1; fi
  "$SUDO" /usr/sbin/chown root:wheel "$support/$label" || return 1
  cat > "$work/job.plist" <<END || return 1
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>MachServices</key><dict><key>$label</key><true/></dict>
  <key>ProgramArguments</key>
  <array>
    <string>$tools/$label</string>
    <string>--app</string><string>$target</string>
    <string>--account</string><string>$account</string>
    <string>--work</string><string>$support/$label</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
END
  plutil -lint -s "$work/job.plist" || return 1
  # It is not running, or it ends here. What it was doing goes on when it starts again.
  "$SUDO" "$LAUNCHCTL" bootout "system/$label" 2>/dev/null || true
  "$SUDO" /bin/mv -f "$tools/$label.new" "$tools/$label" || return 1
  "$SUDO" /bin/cp "$work/job.plist" "$jobs/$label.plist" || return 1
  "$SUDO" /usr/sbin/chown root:wheel "$jobs/$label.plist" || return 1
  "$SUDO" /bin/chmod 644 "$jobs/$label.plist" || return 1
  # launchd takes a moment to let go of the one that ended.
  local n
  for n in 1 2 3 4 5; do
    "$SUDO" "$LAUNCHCTL" bootstrap system "$jobs/$label.plist" 2>/dev/null && return 0
    sleep "$n"
  done
  return 1
}
if [ -n "$account" ]; then
  placer || fail "$name is installed, but not the program that puts later builds in place. Run this again"
  echo "install-mac: later builds are put in place when the owner signs for them in an app"
fi
if [ "$name" = 'Xinu Host' ]; then
  echo "install-mac: Xinu Host is installed. Log in to the standard account made for it and open it from $place"
else
  echo "install-mac: $name is installed. Open it from $place"
fi
