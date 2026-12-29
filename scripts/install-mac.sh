#!/bin/bash
# Installs Xinu Host or the Mac chat app from the disk image of a release, at its place. The image is checked before
# anything is replaced, for a first install, a second one and an update alike.
#
# An administrator runs it. The app then belongs to root, so the standard account that Xinu Bot runs in cannot change it.
#
#   scripts/install-mac.sh [--dry-run] [--folder <name>] [--account <name>] [--reader <file> | --no-reader]
#     <disk image> [release.json]
#   scripts/install-mac.sh --remove <account>
#
# With --dry-run it makes every check and says what it would change, and changes nothing. It asks for no administrator.
#
# With --folder it goes into that folder of the Applications folder, for a second installation on this Mac. The folder
# belongs to root as well, and only the copy in it is replaced.
#
# With --account it also installs xinu-place, the small program of root that puts later builds of Xinu Host in place when
# the owner has signed for them in an app. It serves the account of that name and no other. Without it every update needs
# this script and an administrator. One app belongs to one account.
#
# With Xinu Host comes the reader, the model that looks for passwords and codes in what is written to a bot. It is too big
# for a release (R-299a), so this script, and nothing else, fetches it once from where it is published and compares its
# digest. A fetch that was cut off goes on where it stopped. --reader takes a copy from a disk, for a Mac without the
# internet. With --no-reader none is put there, and Xinu Bot looks with fixed rules alone and says so under Health. One that
# is on this Mac already stays, and stays in use.
#
# --remove takes that program away again, with its job and its folder. The app, the reader and the data of the account stay. An account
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
CURL=/usr/bin/curl
DF=/bin/df
# The reader, as tools/pinned-tools.json has it. All installations of this Mac share the one file.
READER_URL=https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf
READER_SHA=00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4
READER_SIZE=2740937888
MODELS="$LIBRARY/Application Support/Xinu Bot/models"
CACHE="$HOME/Library/Caches/xinu-install"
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
usage='usage: install-mac.sh [--dry-run] [--folder <name>] [--account <name>] [--reader <file> | --no-reader]
         <disk image> [release.json]
       install-mac.sh --remove <account>'
place=$APPLICATIONS
account=
removed=
dry=
reader=
without=
tools="$LIBRARY/PrivilegedHelperTools"
jobs="$LIBRARY/LaunchDaemons"
support="$LIBRARY/Application Support"
while [[ ${1-} == --* ]]; do
  case $1 in
    --dry-run) dry=1 && shift && continue ;;
    --no-reader) without=1 && shift && continue ;;
  esac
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
    --reader)
      [ -f "$2" ] || fail "there is no file $2"
      reader=$2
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
  [ $# -eq 0 ] && [ "$place" = "$APPLICATIONS" ] && [ -z "$account$dry$reader$without" ] || fail "$usage"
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
[ -z "$reader" ] || [ -z "$without" ] || fail "$usage"
# In a dry run: one line for each thing that a real one changes.
would() { echo "install-mac: would $1"; }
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
    if [ -n "$dry" ]; then
      would "first bring $target back, which an earlier install left aside"
      continue
    fi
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
# With the proof of its origin beside the image nobody has to be logged in to GitHub.
if [ -f "$1.sigstore.json" ]; then cp "$1.sigstore.json" "$work/image.dmg.sigstore.json"; fi
# What opens an image could live longer than this script, so it does not get the lock.
"$here/verify-release.sh" "$work/image.dmg" "$work/release.json" 9<&- || fail "nothing was installed"

mkdir "$work/mount"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$work/mount" "$work/image.dmg" 9<&- || fail "the image does not open. Nothing was installed"
if [ -d "$work/mount/Xinu Host.app" ]; then name='Xinu Host'; else name='Xinu Bot'; fi
[ -z "$account" ] || [ -x "$work/mount/$name.app/Contents/MacOS/xinu-place" ] ||
  fail "this image has no program that puts builds in place, so it takes no --account. Nothing was installed"
# Any copy of it counts, as the paths of the programs of another account are not told to everybody.
closed "$name"

target="$place/$name.app"
[ ! -L "$target" ] || fail "$target is a link"
if [ -n "$account" ]; then
  alone "$target"
  [ ! -e "$tools" ] || held "$tools"
  label="$(plutil -extract XinuPlaceId raw -o - "$work/mount/$name.app/Contents/Info.plist").$account"
  # One account has one such program, and the last copy that is installed gets it.
  other=$(word "$jobs/$label.plist" 2)
  if [ "$other" != "$target" ] && [ -d "$other" ]; then
    echo "install-mac: the program that puts later builds in place serves $other now, and an account has only one. It is to serve $target, and then $other gets later builds only with this script"
  fi
fi

# --- The reader. It is there before anybody is asked for a password, as fetching it takes minutes.
is_reader() { [ -f "$1" ] && [ "$(shasum -a 256 "$1" | cut -d ' ' -f 1)" = "$READER_SHA" ]; }
# The disk that a path lies on or will lie on, and the kilobytes that are free there.
disk() {
  local path=$1
  while [ ! -e "$path" ]; do path=$(dirname "$path"); done
  "$DF" -Pk "$path" | awk 'NR == 2 { print $1, $4 }'
}
# Room on a disk with so many kilobytes free, for so many bytes and as many kilobytes to spare.
room() { [[ $1 =~ ^[0-9]+$ ]] && [ "$1" -gt $(($2 / 1024 + $3)) ]; }
SPARE=$((2 * 1024 * 1024))
kept="$MODELS/$READER_SHA.gguf"
source=
fetch=
rest=0
if [ "$name" != 'Xinu Host' ]; then
  [ -z "$reader" ] || fail "$name has no reader, so it takes no --reader. Nothing was installed"
elif [ -z "$without" ]; then
  for folder in "$(dirname "$MODELS")" "$MODELS"; do
    if [ -e "$folder" ] || [ -L "$folder" ]; then held "$folder"; fi
  done
  if ! is_reader "$kept"; then
    if [ -n "$reader" ]; then
      is_reader "$reader" || fail "$reader is not the reader of this release. Nothing was installed"
      source=$reader
    else
      fetch=1
      source="$CACHE/$READER_SHA.part"
      # What an earlier try has fetched counts, unless it is as long as the reader and another file.
      there=$(stat -f %z "$source" 2>/dev/null) || there=0
      if [ "$there" -ge "$READER_SIZE" ] && ! is_reader "$source"; then there=0; fi
      rest=$((READER_SIZE - there))
    fi
    # On one disk macOS shares the blocks of two files, so only what is still to be fetched takes room there.
    read -r here_is free < <(disk "$LIBRARY") || true
    read -r source_is beside < <(disk "$source") || true
    takes=$rest
    if [ "$here_is" != "$source_is" ]; then
      takes=$READER_SIZE
      [ -z "$fetch" ] || room "$beside" "$rest" 0 ||
        fail "the reader needs $((rest / 1000000)) MB on the disk of $CACHE. Nothing was installed"
    fi
    room "$free" "$takes" "$SPARE" ||
      fail "the reader needs $((takes / 1000000)) MB and 2 GB to spare on the disk of macOS. Nothing was installed"
  fi
elif is_reader "$kept"; then
  echo "install-mac: the reader is on this Mac already, and it stays in use. --no-reader only leaves out putting it there"
else
  echo "install-mac: without the reader, as you said"
fi
if [ -n "$dry" ]; then
  [[ " $(id -Gn) " == *' admin '* ]] || echo "install-mac: this account is no administrator, and the real run needs one"
  version=$(plutil -extract CFBundleShortVersionString raw -o - "$work/mount/$name.app/Contents/Info.plist")
  [ -d "$place" ] || would "make the folder $place"
  if [ -d "$target" ]; then
    old=$(plutil -extract CFBundleShortVersionString raw -o - "$target/Contents/Info.plist" 2>/dev/null) || old=unknown
    would "put version $version of $name at $target, in the place of version $old"
  else
    would "put version $version of $name at $target"
  fi
  if [ -n "$account" ]; then
    would "put the program that installs later builds at $tools/$label"
    would "give it the folder $support/$label"
    would "let macOS start it as root, by $jobs/$label.plist"
  fi
  if [ "$rest" -gt 0 ]; then
    what='the reader'
    [ "$rest" -eq "$READER_SIZE" ] || what='the rest of the reader'
    would "fetch $((rest / 1000000)) MB, $what, from $(cut -d / -f 3 <<< "$READER_URL")"
  fi
  [ -z "$source" ] || would "put the reader at $kept"
  echo "install-mac: every check passed. This was a dry run, and nothing was changed"
  exit 0
fi
if [ -n "$fetch" ]; then
  mkdir -p "$CACHE"
  if [ "$rest" -gt 0 ]; then
    [ "$rest" -lt "$READER_SIZE" ] || rm -f "$source"
    echo "install-mac: fetching the reader, $((rest / 1000000)) MB. This takes some minutes"
    "$CURL" --fail --location --proto '=https' --retry 5 --continue-at - --progress-bar --output "$source" "$READER_URL" 9<&- ||
      fail "the reader could not be fetched whole. Nothing was installed. Run this again and it goes on from there, or give a copy with --reader"
  fi
  is_reader "$source" || {
    rm -f "$source"
    fail "what was fetched is not the reader of this release, and it was deleted. Nothing was installed"
  }
fi
place_reader() {
  local folder
  for folder in "$(dirname "$MODELS")" "$MODELS"; do
    [ ! -d "$folder" ] || continue
    "$SUDO" /bin/mkdir -m 755 "$folder" && "$SUDO" /bin/chmod -N "$folder" && "$SUDO" /usr/sbin/chown root:wheel "$folder" || return 1
  done
  "$SUDO" /bin/cp -c "$source" "$kept.new" && "$SUDO" /usr/sbin/chown root:wheel "$kept.new" &&
    "$SUDO" /bin/chmod 644 "$kept.new" || return 1
  # This is the copy that nobody else can change, so it is the one whose digest counts.
  is_reader "$kept.new" || return 1
  "$SUDO" /bin/mv -f "$kept.new" "$kept"
}
echo "install-mac: every check passed. Putting $name in place needs an administrator"
administrator "nothing was installed"
if [ -n "$source" ]; then
  place_reader || {
    "$SUDO" /bin/rm -f "$kept.new"
    fail "the reader could not be put in place. Nothing else was installed"
  }
  [ -z "$fetch" ] || rm -rf "$CACHE"
fi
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
