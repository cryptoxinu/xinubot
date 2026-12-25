#!/bin/bash
# Makes this Mac the home of Xinu Bot: a user account of its own, a locked volume for its data that opens when the Mac
# starts, and the app. It is for a Mac that does other work too (docs/operations/shared-mac.md, R-560 to R-562).
#
# An administrator runs it at the Mac and types passwords only where macOS asks for them.
#
#   scripts/home-setup.sh [--dry-run] [--account <name>] [<disk image of Xinu Host> [release.json]]
#   scripts/home-setup.sh --remove [--dry-run] [--account <name>]
#
# --dry-run prints every step and changes nothing. A second run finds what is done and goes on with the rest. Without an
# image the app is left out. Everything it makes is written into one list first, and --remove takes away what is on that
# list and nothing else. It asks before it deletes the data.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
SUDO=/usr/bin/sudo
DISKUTIL=/usr/sbin/diskutil
SYSADMINCTL=/usr/sbin/sysadminctl
FDESETUP=/usr/bin/fdesetup
LAUNCHCTL=/bin/launchctl
MOUNT=/sbin/mount
MDUTIL=/usr/bin/mdutil
PGREP=/usr/bin/pgrep
ID=/usr/bin/id
HOMEDIR=/usr/sbin/createhomedir
LIBRARY=/Library
APPLICATIONS=/Applications
USERS=/Users
ROOT=0
# Kept free for the bot even when others fill the disk; the most that it may use; what must be left for the others now.
RESERVE_GB=20
QUOTA_GB=70
OTHERS_GB=100

here=$(cd "$(dirname "$0")" && pwd)
say() { echo "home-setup: $1"; }
fail() {
  echo "home-setup: $1" >&2
  exit 1
}
usage='usage: home-setup.sh [--dry-run] [--account <name>] [<disk image> [release.json]]
       home-setup.sh --remove [--dry-run] [--account <name>]'
account=xinubot
dry=
remove=
while [[ ${1-} == --* ]]; do
  case $1 in
    --dry-run) dry=1 ;;
    --remove) remove=1 ;;
    --account)
      [[ ${2-} =~ ^[a-z][a-z0-9]{0,30}$ ]] || fail "--account takes a short name of small letters and digits"
      account=$2
      shift
      ;;
    *) fail "$usage" ;;
  esac
  shift
done
if [ $# -gt 2 ] || { [ -n "$remove" ] && [ $# -gt 0 ]; }; then fail "$usage"; fi
[ "$("$ID" -u)" -ne 0 ] || [ "$ROOT" -ne 0 ] || fail "run it as an administrator and not with sudo. It asks for the password itself"

volume="XinuBot-$account"
base="$LIBRARY/Application Support/XinuHome"
folder="$base/$account"
list="$folder/installed.txt"
key="$folder/volume.key"
opener="$folder/open-volume"
label="local.xinubot.open-volume.$account"
job="$LIBRARY/LaunchDaemons/$label.plist"
app="$APPLICATIONS/Xinu Host.app"

# One step: a sentence for the reader, then the command as root. With --dry-run the command is only shown.
step() {
  say "$1"
  shift
  if [ -n "$dry" ]; then
    printf '    would run:'
    printf ' %q' "$@"
    echo
    return 0
  fi
  "$@"
}
as_root() {
  local text=$1
  shift
  step "$text" "$SUDO" "$@"
}
known() { [ -f "$list" ] && grep -qxF "$1	$2" "$list"; }
# Before it is made, so that whatever is cut off can still be found.
note() {
  [ -z "$dry" ] || return 0
  known "$1" "$2" || printf '%s\t%s\n' "$1" "$2" | "$SUDO" /usr/bin/tee -a "$list" >/dev/null || fail "the list $list cannot be written"
}
number() { "$ID" -u "$account" 2>/dev/null || true; }
home_of() {
  local home="$USERS/$account"
  [ ! -L "$home" ] || fail "$home is a link"
  echo "$home"
}
container() { "$DISKUTIL" info -plist /System/Volumes/Data | plutil -extract "$1" raw -o - -; }
# The identity of our volume, or nothing. One that somebody gave another name is still ours: it is on the list by its
# identity too, so that its key is never taken away as if it were gone. Two are nobody's to choose from.
identity() {
  local all n=0 name of found=
  all=$("$DISKUTIL" apfs list -plist "$disk") || fail "the volumes of this Mac could not be read"
  while name=$(plutil -extract "Containers.0.Volumes.$n.Name" raw -o - - <<<"$all" 2>/dev/null); do
    of=$(plutil -extract "Containers.0.Volumes.$n.APFSVolumeUUID" raw -o - - <<<"$all")
    if [ "$name" = "$volume" ] || known identity "$of"; then
      [ -z "$found" ] || fail "there are two volumes that could be $volume"
      found=$of
    fi
    n=$((n + 1))
  done
  [ -z "$found" ] || [[ $found =~ ^[0-9A-F-]{36}$ ]] || fail "the identity of $volume could not be read"
  echo "$found"
}
# The home folder is closed to an administrator too, so root looks.
there() { [ -z "$dry" ] && "$SUDO" /bin/test "$@"; }
# shellcheck disable=SC2016
has_key() {
  if [ -n "$dry" ]; then known key "$key"; else
    "$SUDO" /bin/sh -c '[ -f "$1" ] && [ "$(/usr/bin/wc -c < "$1")" -eq 64 ]' sh "$key"
  fi
}
is_open() { "$MOUNT" | grep -qF " on $1 ("; }
# The account can put a link into its own folder, and root would follow it. Asked also while the volume is open: macOS
# goes on naming the old place when a folder above it was moved.
no_link() {
  local part
  for part in "$home/Library" "$home/Library/Application Support" "$place"; do
    ! there -L "$part" || fail "$part is a link"
  done
}
# Root works in the folders of this account only while nothing of it can change them underneath.
nobody_in() {
  local uid answer=0
  uid=$(number)
  [ -n "$uid" ] || return 0
  "$PGREP" -qu "$uid" || answer=$?
  case $answer in
    1) ;;
    0) fail "the user $account is signed in. Sign it out first" ;;
    *) fail "it is not known whether the user $account is signed in" ;;
  esac
}
administrator() { [ -n "$dry" ] || "$SUDO" -v || fail "this account is not an administrator. Nothing was changed"; }

disk=$(container APFSContainerReference) || fail "the disk of this Mac could not be read"
[[ $disk =~ ^disk[0-9]+$ ]] || fail "the disk of this Mac could not be read"

if [ -n "$remove" ]; then
  [ -f "$list" ] || fail "nothing of Xinu Bot was set up here for $account"
  nobody_in
  administrator
  home=$(home_of)
  place="$home/Library/Application Support/XinuBot"
  no_link
  uid=$(number)
  if known updates "$account"; then
    for placer in "$LIBRARY/LaunchDaemons/"*".place.$uid.plist"; do
      [ -n "$uid" ] && [ -f "$placer" ] || continue
      step "Take away what puts later builds in place" "$here/install-mac.sh" --remove "$account"
    done
  fi
  if known app "$app"; then
    as_root "Take away the app" /bin/rm -rf "$app"
  fi
  if known job "$label"; then
    as_root "End the job that opens the volume" "$LAUNCHCTL" bootout "system/$label" 2>/dev/null || true
    as_root "Take away the job" /bin/rm -f "$job"
  fi
  if known volume "$volume"; then
    of=$(identity)
    if is_open "$place"; then as_root "Close the volume" "$DISKUTIL" unmount "$place"; fi
    answer=
    if [ -n "$of" ] && [ -z "$dry" ]; then
      say "The volume $volume holds everything that Xinu Bot knows. Without a backup it is gone for good."
      printf 'home-setup: Type %s to delete it, or press Return to keep it: ' "$account"
      read -r answer || true
    fi
    if [ -n "$of" ] && [ -z "$dry" ] && [ "$answer" != "$account" ]; then
      say "The volume stays, with its key and the account that it belongs to. Run this again to delete them"
      exit 0
    fi
    [ -z "$of" ] || as_root "Delete the volume and all its data" "$DISKUTIL" apfs deleteVolume "$of"
    if there -d "$place"; then as_root "Take away the empty folder where it opened" /bin/rmdir "$place" || true; fi
  fi
  if known account "$account" && [ -n "$uid" ]; then
    step "Delete the user $account. macOS asks for your password" "$SYSADMINCTL" -deleteUser "$account" interactive
    [ -n "$dry" ] || [ -z "$(number)" ] || fail "the user $account is still there. Run this again"
  fi
  # The key and the list go last: until then this can be run again and finds the rest.
  as_root "Take away the key and the list" /bin/rm -rf "$folder"
  [ -n "$dry" ] || "$SUDO" /bin/rmdir "$base" 2>/dev/null || true
  if [ -n "$dry" ]; then say "Nothing was changed"; else say "Everything that was set up for $account is gone"; fi
  exit 0
fi

# -- What must be so before anything is made

"$FDESETUP" status | grep -q '^FileVault is On' || fail "FileVault is off. Turn it on first: the key of the volume lies on this disk"
free=$(container APFSContainerFree) || fail "the free disk could not be read"
uuid=$(identity)
if [ -n "$uuid" ]; then
  known volume "$volume" || fail "there is a volume $volume already, and this script did not make it"
elif [ "$free" -lt $(((RESERVE_GB + OTHERS_GB) * 1000000000)) ]; then
  fail "only $((free / 1000000000)) GB of the disk are free. $RESERVE_GB GB are kept for Xinu Bot, and $OTHERS_GB GB have to be left for the other work of this Mac"
fi
if [ $# -gt 0 ]; then
  [ -f "$1" ] || fail "there is no such image"
  [ -x "$here/install-mac.sh" ] || fail "install-mac.sh has to lie beside this script"
fi
[ ! -L "$base" ] && [ ! -L "$folder" ] || fail "$folder is a link"
if [ -n "$(number)" ]; then
  [ "$(number)" -ge 500 ] || fail "$account is an account of macOS"
  ! "$ID" -Gn "$account" | tr ' ' '\n' | grep -qx admin || fail "the user $account is an administrator. Xinu Bot runs in a standard account"
  nobody_in
fi
administrator

# -- The list

if [ ! -f "$list" ]; then
  as_root "Make the folder for the list, the key and the job" /bin/mkdir -p -m 755 "$folder"
  as_root "It belongs to root" /usr/sbin/chown root:wheel "$base" "$folder"
fi

# -- The account

if [ -z "$(number)" ]; then
  note account "$account"
  step "Make the standard user $account. macOS asks for a new password for it, then for yours. Keep the new one in your password manager" \
    "$SYSADMINCTL" -addUser "$account" -fullName "Xinu Bot" -password - -adminUser "$("$ID" -un)" -adminPassword -
  [ -n "$dry" ] || [ -n "$(number)" ] || fail "the user $account was not made. Run this again"
fi
home=$(home_of)
place="$home/Library/Application Support/XinuBot"
no_link
if [ -z "$dry" ]; then
  "$SYSADMINCTL" -secureTokenStatus "$account" 2>&1 | grep -q ENABLED ||
    fail "the user $account cannot unlock this disk after a restart. In System Settings, Users & Groups, delete it, and run this again"
fi
[ -d "$home" ] || as_root "Make its home folder" "$HOMEDIR" -c -u "$account"
as_root "Close its home folder to everybody else" /bin/chmod 700 "$home"

# -- The volume

if ! is_open "$place"; then
  for part in "$home/Library" "$home/Library/Application Support"; do
    there -d "$part" || as_root "Make $part" /usr/bin/install -d -o "$account" -g staff -m 700 "$part"
  done
  if there -d "$place"; then
    [ -z "$("$SUDO" /bin/ls -A "$place")" ] || fail "$place holds data already. Nothing was put in its way"
  fi
  # While the volume is closed this folder stands in its place, and the bot can write nothing there.
  as_root "Make the empty folder where the volume opens" /usr/bin/install -d -o root -g wheel -m 555 "$place"
fi
if ! has_key; then
  [ -z "$uuid" ] || fail "the key of the volume $volume is gone. Its data can only come back from a backup"
  note key "$key"
  # shellcheck disable=SC2016
  as_root "Make a secret key for the volume that only root can read" \
    /bin/sh -c 'umask 077; /usr/bin/openssl rand -hex 32 | /usr/bin/tr -d "\n" > "$1" && /bin/chmod 400 "$1"' sh "$key"
fi
if [ -z "$uuid" ]; then
  note volume "$volume"
  # shellcheck disable=SC2016
  as_root "Make the encrypted volume $volume: $RESERVE_GB GB are kept free for it, and it takes $QUOTA_GB GB at most" \
    /bin/sh -c '[ "$(/usr/bin/wc -c < "$4")" -eq 64 ] && exec "$1" apfs addVolume "$2" APFS "$3" -stdinpassphrase -reserve "$5" -quota "$6" -nomount < "$4"' \
    sh "$DISKUTIL" "$disk" "$volume" "$key" "${RESERVE_GB}g" "${QUOTA_GB}g"
  if [ -n "$dry" ]; then uuid=00000000-0000-0000-0000-000000000000; else uuid=$(identity); fi
  [ -n "$uuid" ] || fail "the volume was not made. Run this again"
fi
note identity "$uuid"

# -- What opens it at each start of the Mac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
{
  cat <<'END'
#!/bin/sh
# Opens the data volume of Xinu Bot when the Mac starts, and ends (R-561). Made by home-setup.sh; --remove takes it away.
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
END
  printf 'volume=%q\nplace=%q\nkey=%q\nDISKUTIL=%q\nMOUNT=%q\n' "$uuid" "$place" "$key" "$DISKUTIL" "$MOUNT"
  cat <<'END'
is_open() { "$MOUNT" | grep -qF " on $place ("; }
n=0
until is_open; do
  n=$((n + 1))
  [ "$n" -le 30 ] || { echo "open-volume: the volume could not be opened"; exit 1; }
  [ "$n" -eq 1 ] || sleep 2
  # It says no when the volume is unlocked already, so only the mount counts.
  "$DISKUTIL" apfs unlockVolume "$volume" -user disk -stdinpassphrase -nomount < "$key" >/dev/null 2>&1
  device=$("$DISKUTIL" info -plist "$volume" 2>/dev/null | plutil -extract DeviceNode raw -o - - 2>/dev/null) || continue
  # The place lies in a folder of the bot. A link that something put there leads nowhere, and nothing on the volume can
  # become root.
  "$MOUNT" -t apfs -o nobrowse,nosuid,nodev,nofollow "$device" "$place" 2>/dev/null
done
END
} > "$work/open-volume"
cat > "$work/job.plist" <<END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$opener</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
END
{ /bin/sh -n "$work/open-volume" && plutil -lint -s "$work/job.plist"; } || fail "the job could not be written"
if ! cmp -s "$work/open-volume" "$opener" || ! cmp -s "$work/job.plist" "$job"; then
  note job "$label"
  as_root "Put the program in place that opens the volume at each start" /usr/bin/install -o root -g wheel -m 755 "$work/open-volume" "$opener"
  as_root "Put its job in place" /usr/bin/install -o root -g wheel -m 644 "$work/job.plist" "$job"
  as_root "End an older one" "$LAUNCHCTL" bootout "system/$label" 2>/dev/null || true
fi
if ! is_open "$place"; then
  # It says no when the volume is locked already.
  as_root "Lock it, so that opening it proves the key" "$DISKUTIL" apfs lockVolume "$uuid" || true
  as_root "Open the volume now, in the way that each start does" "$opener"
  [ -n "$dry" ] || is_open "$place" || fail "the volume did not open. Run this again"
fi
as_root "The volume belongs to $account alone" /usr/sbin/chown "$account:staff" "$place"
as_root "Close it to everybody else" /bin/chmod 700 "$place"
# As the account and not as root: a link of that name on the volume would lead root anywhere.
as_root "Leave it out of the search of the Mac" -u "$account" /usr/bin/touch "$place/.metadata_never_index"
as_root "Turn the index off, where there is one" "$MDUTIL" -i off "$place" || true
# After a restart launchd runs it by itself. Now it only learns of it.
"$LAUNCHCTL" print "system/$label" >/dev/null 2>&1 || as_root "Tell launchd about the job" "$LAUNCHCTL" bootstrap system "$job"

# -- The app

if [ $# -gt 0 ]; then
  [ -e "$app" ] || note app "$app"
  note updates "$account"
  step "Check the image and put Xinu Host in place" "$here/install-mac.sh" --account "$account" "$@"
else
  say "No image was given, so the app was left out"
fi

if [ -n "$dry" ]; then
  say "Nothing was changed"
  exit 0
fi
say "Done. What was made is in $list"
say "Now sign in as Xinu Bot, open Xinu Host, and follow its Setup. Then lock the screen and do not sign out"
say "After each restart somebody has to sign in at this Mac as Xinu Bot. Until then nothing of it runs"
