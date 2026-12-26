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
# image the app is left out.
#
# Everything it makes is written into one list first. --remove takes away what is on that list, found again by an identity
# that nothing else has, and nothing else. It asks before it changes anything. When something is unreadable, missing or
# there twice, it stops and says so. The key of the volume goes last, once the volume is seen to be gone.
#
# Root works only in folders that root alone can change, and never by a path through the home folder of the account.
set -euo pipefail
umask 022
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
SUDO=/usr/bin/sudo
DISKUTIL=/usr/sbin/diskutil
SYSADMINCTL=/usr/sbin/sysadminctl
FDESETUP=/usr/bin/fdesetup
LAUNCHCTL=/bin/launchctl
MOUNT=/sbin/mount
TMUTIL=/usr/bin/tmutil
DSCL=/usr/bin/dscl
SHARING=/usr/sbin/sharing
MEMBER=/usr/bin/dsmemberutil
PGREP=/usr/bin/pgrep
PKILL=/usr/bin/pkill
CHOWN=/usr/sbin/chown
ID=/usr/bin/id
LIBRARY=/Library
APPLICATIONS=/Applications
USERS=/Users
# The owner of the folders that root works in.
ROOT=0
# Kept free for the bot even when others fill the disk; the most that it may use, and the least that is worth it; what the
# others have left when the bot uses all of that.
RESERVE_GB=20
QUOTA_GB=70
SMALLEST_GB=30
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
log="$folder/open-volume.log"
# Where the volume opens. Only root can write above it. Xinu Host looks for its data here (DataRoot.swift).
place="$folder/data"
label="local.xinubot.open-volume.$account"
job="$LIBRARY/LaunchDaemons/$label.plist"
app="$APPLICATIONS/Xinu Host.app"
home="$USERS/$account"
# Two users of a Mac cannot have the same full name.
person="Xinu Bot"
[ "$account" = xinubot ] || person="Xinu Bot ($account)"
# Where Xinu Host keeps its data when there is no volume.
unlocked="$home/Library/Application Support/XinuBot"
installer="$here/install-mac.sh"

# -- Steps

# A sentence for the reader, then the command. With --dry-run the command is only shown.
step() {
  local text=$1
  say "$text"
  shift
  if [ -n "$dry" ]; then
    printf '    would run:'
    printf ' %q' "$@"
    echo
    return 0
  fi
  "$@" || fail "that did not work: $text. Nothing more was changed. Run this again once the reason above is repaired"
}
as_root() {
  local text=$1
  shift
  step "$text" "$SUDO" "$@"
}
# A yes or no that root sees. Anything else, such as a refused password, is no answer.
root_sees() {
  local what=$1 answer
  shift
  answer=$("$SUDO" /bin/sh -c "if $what; then echo yes; else echo no; fi" sh "$@") || answer=
  case $answer in
    yes) return 0 ;;
    no) return 1 ;;
    *) fail "root could not look at ${1:-this Mac}. Nothing more was changed" ;;
  esac
}
digest() { printf '%s\n' "$1" | /usr/bin/shasum -a 256 | cut -c 1-64; }
# A text for root, given through a pipe: it lies in no folder that another program of this account could change. It
# takes its place whole or not at all.
# shellcheck disable=SC2016
put() {
  local mode=$1 where=$2 text=$3
  printf '%s\n' "$text" | "$SUDO" /bin/sh -c '
    umask 077
    /bin/cat > "$1.new" && [ "$(/usr/bin/shasum -a 256 < "$1.new" | /usr/bin/cut -c 1-64)" = "$3" ] || exit 1
    "$4" root:wheel "$1.new" && /bin/chmod "$2" "$1.new" && /bin/mv -f "$1.new" "$1"' \
    sh "$where" "$mode" "$(digest "$text")" "$CHOWN" || fail "$where cannot be written"
}
administrator() { [ -n "$dry" ] || "$SUDO" -v || fail "this account is not an administrator. Nothing was changed"; }

# -- The list: one line for each thing, a word and its value, and last the digest of the lines above it

entries=
read_list() {
  local all
  [ ! -L "$base" ] && [ ! -L "$folder" ] && [ ! -L "$list" ] || fail "$folder is a link. Nothing was changed"
  [ -e "$folder" ] || return 0
  if [ ! -e "$list" ]; then
    # Cut off right after the folder was made.
    all=$(ls -A "$folder") || fail "$folder cannot be read. Nothing was changed"
    [ -z "$all" ] || [ "$all" = installed.txt.new ] || fail "$folder has no list, but it holds: ${all//$'\n'/, }. Nothing was changed"
    return 0
  fi
  all=$(cat "$list") || fail "the list $list cannot be read. Nothing was changed"
  entries=${all%$'\n'*}
  [ "$all" = "$entries"$'\n'"check	$(digest "$entries")" ] ||
    fail "the list $list is not as this script left it, so it is not sure what belongs to Xinu Bot. Nothing was changed. The key of the volume lies beside it: keep that folder"
}
entry() {
  local word value
  while IFS=$'\t' read -r word value; do
    if [ "$word" = "$1" ]; then
      echo "$value"
      return 0
    fi
  done <<<"$entries"
}
# Before the thing is made, so that whatever is cut off can still be found.
note() {
  local before
  before=$(entry "$1")
  [ "$before" != "$2" ] || return 0
  [ -z "$before" ] || fail "the list says $1 $before, and now it is $2. Nothing more was changed"
  entries="${entries:+$entries$'\n'}$1	$2"
  if [ -n "$dry" ]; then echo "    would write on the list: $1 $2"; else put 644 "$list" "$entries"$'\n'"check	$(digest "$entries")"; fi
}

# -- What this Mac says

# Every volume of every disk. An answer with a gap in it is no answer.
ids=()
names=()
boxes=()
used=()
volumes() {
  local all n=0 m count many id name box size gap="the volumes of this Mac could not be read whole. Nothing more was changed"
  ids=() names=() boxes=() used=()
  all=$("$DISKUTIL" apfs list -plist) || fail "$gap"
  count=$(plutil -extract Containers raw -o - - <<<"$all" 2>/dev/null) && [[ $count =~ ^[1-9][0-9]*$ ]] || fail "$gap"
  while [ "$n" -lt "$count" ]; do
    box=$(plutil -extract "Containers.$n.ContainerReference" raw -o - - <<<"$all" 2>/dev/null) || fail "$gap"
    many=$(plutil -extract "Containers.$n.Volumes" raw -o - - <<<"$all" 2>/dev/null) && [[ $many =~ ^[0-9]+$ ]] || fail "$gap"
    m=0
    while [ "$m" -lt "$many" ]; do
      name=$(plutil -extract "Containers.$n.Volumes.$m.Name" raw -o - - <<<"$all" 2>/dev/null) || fail "$gap"
      id=$(plutil -extract "Containers.$n.Volumes.$m.APFSVolumeUUID" raw -o - - <<<"$all" 2>/dev/null) || fail "$gap"
      size=$(plutil -extract "Containers.$n.Volumes.$m.CapacityInUse" raw -o - - <<<"$all" 2>/dev/null) || size=0
      [[ $id =~ ^[0-9A-Fa-f-]{36}$ ]] || fail "$gap"
      ids+=("$id") names+=("$name") boxes+=("$box") used+=("$size")
      m=$((m + 1))
    done
    n=$((n + 1))
  done
}
# Sets `at` to the one volume with this identity, or this name, or to nothing.
at=
find_volume() {
  local n=0 is
  at=
  while [ "$n" -lt "${#ids[@]}" ]; do
    if [ "$1" = id ]; then is=${ids[n]}; else is=${names[n]}; fi
    if [ "$is" = "$2" ]; then
      [ -z "$at" ] || fail "there are two volumes with the $1 $2. Nothing more was changed"
      at=$n
    fi
    n=$((n + 1))
  done
}
# Where the volume with this identity is open, or nothing.
open_at() {
  local device all line
  device=$("$DISKUTIL" info -plist "$1" | plutil -extract DeviceNode raw -o - -) || return 1
  all=$("$MOUNT") || return 1
  while read -r line; do
    if [[ $line == "$device on "* ]]; then
      line=${line#"$device on "}
      line=${line% (*}
      echo "${line#/System/Volumes/Data}"
      return 0
    fi
  done <<<"$all"
}
where=
look_where() { where=$(open_at "$1") || fail "it is not known where the volume $volume is open. Nothing more was changed"; }
# The key on this disk opens that volume, so it is the one that was made with it. The user "disk" of a volume has the UUID of
# the volume.
# shellcheck disable=SC2016
key_fits() {
  root_sees '"$1" apfs unlockVolume "$2" -user "$2" -stdinpassphrase -verify < "$3" >/dev/null 2>&1' "$DISKUTIL" "$1" "$key"
}

# The user of our name: its number and its identity, or nothing.
number=
guid=
look_user() {
  local all name value
  number=
  guid=
  all=$("$DSCL" . -list /Users UniqueID) && [[ $all == *root* ]] || fail "the users of this Mac could not be read. Nothing more was changed"
  while read -r name value; do
    [ "$name" != "$account" ] || number=$value
  done <<<"$all"
  [ -n "$number" ] || return 0
  value=$("$DSCL" . -read "/Users/$account" GeneratedUID) || value=
  guid=${value#GeneratedUID: }
  [[ $guid =~ ^[0-9A-F-]{36}$ && $number =~ ^[0-9]+$ ]] || fail "the user $account could not be read. Nothing more was changed"
}
# The user is the one that this script made, or it is not there.
same_user() {
  local uid id
  uid=$(entry uid)
  id=$(entry account-id)
  look_user
  [ -n "$number" ] || return 0
  if [ "$number" != "$uid" ] || [ "$guid" != "${id:-$guid}" ]; then
    fail "there is a user $account that this script did not make. Nothing was changed. Take another name with --account"
  fi
}
# macOS offers the folder Public of every new user to others on the network, guests too, as soon as File Sharing is on. It
# makes a group for that, and leaves the group behind when the user is deleted. Sets both for this user, or to nothing.
share=
share_group=
look_share() {
  local all one path id gap="the shared folders of this Mac could not be read. Nothing more was changed"
  share=
  share_group=
  all=$("$DSCL" . -list /SharePoints) || fail "$gap"
  while IFS= read -r one; do
    [ -n "$one" ] || continue
    path=$("$DSCL" . -read "/SharePoints/$one" directory_path) || fail "$gap"
    [ "${path##* }" = "$home/Public" ] || continue
    [ -z "$share" ] || fail "$home/Public is shared twice. Nothing more was changed"
    share=$one
  done <<<"$all"
  [ -n "$share" ] || return 0
  id=$("$DSCL" . -read "/SharePoints/$share" sharepoint_group_id) || fail "$gap"
  id=${id##* }
  [[ $id =~ ^[0-9A-F-]{36}$ ]] || return 0
  all=$("$DSCL" . -search /Groups GeneratedUID "$id") || fail "$gap"
  [ -n "$all" ] || return 0
  share_group=${all%%[[:space:]]*}
  [[ $share_group =~ ^com\.apple\.sharepoint\.group\.[0-9]+$ ]] ||
    fail "the group $share_group of the shared folder of $account is not one that macOS made for it. Nothing more was changed"
}
# The group first: the folder leads to it.
unshare() {
  [ -z "$share_group" ] || as_root "Delete the group that macOS made for sharing its folder Public" "$DSCL" . -delete "/Groups/$share_group"
  [ -z "$share" ] || as_root "Do not offer its folder Public to others on the network" "$SHARING" -r "$share"
}
# Whether a program runs. Only the two clear answers count.
running() {
  local answer=0
  "$PGREP" -q "$@" || answer=$?
  [ "$answer" -le 1 ] || fail "it is not known which programs run. Nothing more was changed"
  return "$answer"
}
loaded() { "$LAUNCHCTL" print "$1" >/dev/null 2>&1; }
# Only for a folder that root alone can change.
held() {
  local owner mode acl
  [ ! -L "$1" ] && [ -d "$1" ] || fail "$1 is not a folder. Nothing was changed"
  read -r owner mode < <(stat -f '%u %Lp' "$1") || fail "$1 could not be read. Nothing was changed"
  acl=$(ls -lde "$1") || fail "$1 could not be read. Nothing was changed"
  if [ "$owner" != "$ROOT" ] || [ $((8#$mode & 8#22)) -ne 0 ] || [[ $acl == *' allow '* ]]; then
    fail "others than root may change $1, and a program of root would lie in it. Nothing was changed. An administrator closes it with: sudo chown root \"$1\"; sudo chmod -N \"$1\"; sudo chmod go-w \"$1\""
  fi
}
of_disk() { "$DISKUTIL" info -plist /System/Volumes/Data | plutil -extract "$1" raw -o - -; }

read_list
disk=$(of_disk APFSContainerReference) && [[ $disk =~ ^disk[0-9]+$ ]] || fail "the disk of this Mac could not be read"
volumes

if [ -n "$remove" ]; then
  # -- Everything is looked at and asked before the first change

  [ -n "$entries" ] || fail "nothing of Xinu Bot was set up here for $account"
  administrator
  uuid=$(entry volume-id)
  gone=$(entry deleting)
  if [ -n "$uuid" ]; then
    find_volume id "$uuid"
    if [ -z "$at" ] && [ "$gone" != "$uuid" ]; then
      fail "the volume $uuid is on the list and not on this Mac. Nothing was changed, and its key stays in $folder. Attach the disk that it is on. If it was deleted by hand, delete that folder by hand too"
    fi
  else
    find_volume name "$volume"
    if [ -n "$at" ]; then
      if [ -z "$(entry volume)" ] || { [ -z "$dry" ] && ! key_fits "${ids[at]}"; }; then
        fail "there is a volume $volume that this script did not make. Nothing was changed"
      fi
      uuid=${ids[at]}
    fi
  fi
  size=
  where=
  if [ -n "$at" ]; then
    size=$((used[at] / 1000000))
    look_where "$uuid"
  fi

  same_user
  uid=$(entry uid)
  if [ -n "$number" ]; then
    if [ "$("$DSCL" . -read "/Users/$account" NFSHomeDirectory)" != "NFSHomeDirectory: $home" ] || [ -L "$home" ]; then
      fail "the home folder of $account is not at $home. Nothing was changed"
    fi
    ! loaded "gui/$number" || fail "the user $account is signed in. Sign it out first. Nothing was changed"
    look_share
  elif [ -n "$(entry account-id)" ] && [[ $("$DSCL" . -search /Users GeneratedUID "$(entry account-id)") == *GeneratedUID* ]]; then
    fail "the user $account has another name now. Nothing was changed. Name it $account again"
  fi
  mounts=$("$MOUNT") || fail "it is not known what is open on this Mac. Nothing was changed"
  [[ $mounts != *"$home/"* ]] || fail "something else is open inside $home. Close it first. Nothing was changed"
  inside=
  # shellcheck disable=SC2016
  if [ -z "$dry" ]; then
    if [ "$where" != "$place" ] && root_sees '[ -d "$1" ] && [ -n "$(/bin/ls -A "$1")" ]' "$place"; then
      fail "$place holds data although the volume is not open there. Nothing was changed"
    fi
    if root_sees '[ -d "$1" ] && [ -n "$(/bin/ls -A "$1")" ]' "$unlocked"; then
      fail "$unlocked holds data that is not on the volume. Nothing was changed. Move it away or delete it first"
    fi
    if root_sees '[ -d "$1" ]' "$home"; then
      inside=$("$SUDO" /bin/ls -A "$home") || fail "$home could not be read. Nothing was changed"
    fi
  fi

  if [ -e "$job" ] || [ -L "$job" ]; then
    if [ -L "$job" ] || [ "$(plutil -extract ProgramArguments.0 raw -o - "$job" 2>/dev/null)" != "$opener" ]; then
      fail "$job is not the job that this script made. Nothing was changed"
    fi
  fi
  placers=()
  for placer in "$LIBRARY/LaunchDaemons/"*.place.*.plist; do
    [ -e "$placer" ] || continue
    if [ -n "$uid" ] && [[ $placer == *".place.$uid.plist" ]]; then
      placers+=("$placer")
    elif [ "$(plutil -extract ProgramArguments.2 raw -o - "$placer" 2>/dev/null)" = "$app" ]; then
      fail "the app $app belongs to another account by now ($(basename "$placer")). Nothing was changed"
    fi
  done
  if [ "${#placers[@]}" -gt 0 ] && ! grep -qs -- '--remove <account>' "$installer"; then
    fail "install-mac.sh has to lie beside this script. Nothing was changed"
  fi
  if [ -n "$(entry app)" ] && [ -e "$app" ]; then
    if [ -L "$app" ] || ! plutil -extract XinuPlaceId raw -o - "$app/Contents/Info.plist" >/dev/null 2>&1; then
      fail "$app is not the app that was installed. Nothing was changed"
    fi
    ! running -x 'Xinu Host' || fail "Xinu Host is open. Quit it first. Nothing was changed"
  fi

  say "This takes away everything that was set up for $account, for good:"
  [ -z "$at" ] || echo "  - the volume ${names[at]} with all that Xinu Bot knows ($size MB, the room kept free for it included)"
  [ -z "$number" ] || echo "  - the user $account with its passwords and the home folder $home. In it: ${inside//$'\n'/, }"
  [ -z "$(entry app)" ] || echo "  - the app $app"
  echo "  - the jobs of root for it, the key and the list in $folder"
  echo "  Without a backup nobody can bring the data back."
  if [ -n "$dry" ]; then
    say "It would ask now, and go on only after the name $account was typed"
  else
    trap '"$SUDO" -k' EXIT
    printf 'home-setup: Type %s to delete all of it. Anything else changes nothing: ' "$account"
    answer=
    read -r answer || true
    if [ "$answer" != "$account" ]; then
      echo
      say "Nothing was changed"
      exit 0
    fi
  fi

  # -- The changes

  if [ -n "$number" ] && running -U "$number"; then
    say "End what still runs for $account"
    n=0
    while [ -z "$dry" ] && running -U "$number"; do
      [ "$n" -lt 15 ] || fail "programs of $account go on running: $("$PGREP" -lU "$number" | tr '\n' ' '). Run this again"
      n=$((n + 1))
      # launchd ends what it started for the user, and not what came from elsewhere. Only what runs afterwards counts.
      # shellcheck disable=SC2016
      "$SUDO" /bin/sh -c '"$1" bootout "user/$3" 2>/dev/null; "$2" -KILL -U "$3"; exit 0' sh "$LAUNCHCTL" "$PKILL" "$number"
      sleep 1
    done
  fi
  if [ "${#placers[@]}" -gt 0 ]; then
    step "Take away what puts later builds in place" "$installer" --remove "$uid"
    for placer in "${placers[@]}"; do
      [ -n "$dry" ] || [ ! -e "$placer" ] || fail "$placer is still there. Run this again"
    done
  fi
  if [ -n "$(entry app)" ] && [ -e "$app" ]; then as_root "Take away the app" /bin/rm -rf "$app"; fi
  if loaded "system/$label"; then as_root "End the job that opens the volume" "$LAUNCHCTL" bootout "system/$label"; fi
  if [ -e "$job" ]; then as_root "Take away the job" /bin/rm -f "$job"; fi
  if [ -n "$at" ]; then
    note volume-id "$uuid"
    note deleting "$uuid"
    if [ -n "$where" ]; then
      if [ "$where" = "$place" ] && [ -z "$dry" ]; then
        "$SUDO" "$TMUTIL" removeexclusion -v "$place" ||
          say "Time Machine keeps the identity of the volume on the list of what it leaves out. That does no harm"
      fi
      as_root "Close the volume" "$DISKUTIL" unmount "$uuid"
    fi
    as_root "Delete the volume and all its data" "$DISKUTIL" apfs deleteVolume "$uuid"
    if [ -z "$dry" ]; then
      volumes
      find_volume id "$uuid"
      [ -z "$at" ] || fail "the volume $uuid is still there, so its key stays. Run this again"
    fi
  fi
  if [ -n "$number" ]; then
    unshare
    as_root "Delete the user $account and its home folder" "$SYSADMINCTL" -deleteUser "$account"
    if [ -z "$dry" ]; then
      look_user
      [ -z "$number" ] && [ ! -e "$home" ] ||
        fail "macOS did not delete the user $account whole. Give Terminal \"Full Disk Access\" in System Settings, Privacy & Security, and run this again"
    fi
  fi
  # The key goes now, and the list after it: until then this can be run again and finds the rest.
  if [ -n "$dry" ] || [ -d "$place" ]; then as_root "Take away the empty folder where the volume opened" /bin/rmdir "$place"; fi
  as_root "Take away the key" /bin/rm -f "$opener" "$opener.new" "$log" "$key"
  as_root "Take away the list" /bin/rm -f "$list" "$list.new"
  as_root "Take away the folder" /bin/rmdir "$folder"
  # Another account may have its own beside it.
  if [ -z "$dry" ] && [ -z "$(ls -A "$base")" ]; then as_root "And the one above it" /bin/rmdir "$base"; fi
  if [ -n "$dry" ]; then say "Nothing was changed"; else say "Everything that was set up for $account is gone"; fi
  exit 0
fi

# -- What must be so before anything is made

"$FDESETUP" isactive >/dev/null || fail "FileVault is off. Turn it on first: the key of the volume lies on this disk"
if [ $# -gt 0 ]; then
  [ -f "$1" ] || fail "there is no such image"
  [ -f "${2:-"$(dirname "$1")/release.json"}" ] || fail "release.json has to lie beside the image"
  [ -x "$installer" ] && [ -x "$here/verify-release.sh" ] || fail "install-mac.sh and verify-release.sh have to lie beside this script"
  grep -q -- '--account <name>' "$installer" || fail "the install-mac.sh beside this script is too old for it"
  # Before anything is made. install-mac.sh checks the copy that it installs once more.
  "$here/verify-release.sh" "$@" || fail "this is not a release of Xinu Bot. Nothing was changed"
fi
for part in "$LIBRARY" "$LIBRARY/Application Support" "$LIBRARY/LaunchDaemons"; do held "$part"; done
for part in "$base" "$folder"; do [ ! -e "$part" ] || held "$part"; done
[ -z "$(entry deleting)" ] || fail "taking it away was begun and not ended. Run this with --remove first"

uuid=$(entry volume-id)
quota=
if [ -n "$uuid" ]; then
  find_volume id "$uuid"
  [ -n "$at" ] || fail "the volume $uuid is on the list and not on this Mac. Nothing was changed"
else
  find_volume name "$volume"
  if [ -n "$at" ]; then
    [ -n "$(entry volume)" ] || fail "there is a volume $volume already, and this script did not make it"
  else
    free=$(of_disk APFSContainerFree) && [[ $free =~ ^[0-9]+$ ]] || fail "the free disk could not be read"
    quota=$((free / 1000000000 - OTHERS_GB))
    [ "$quota" -le "$QUOTA_GB" ] || quota=$QUOTA_GB
    [ "$quota" -ge "$SMALLEST_GB" ] ||
      fail "only $((free / 1000000000)) GB of the disk are free. Xinu Bot needs $SMALLEST_GB GB at the least, and $OTHERS_GB GB have to stay free for the other work of this Mac when it uses all of them"
  fi
fi

# Every user may sign in from afar where the group that says who may is missing.
by_ssh=
if loaded system/com.openssh.sshd; then
  by_ssh=1
  "$DSCL" . -read /Groups/com.apple.access_ssh RecordName >/dev/null 2>&1 ||
    fail "every user of this Mac may sign in by SSH, and so could Xinu Bot's. Nothing was changed. In System Settings, Sharing, Remote Login, choose \"Only these users\", keep your administrators on that list, and run this again"
fi

same_user
if [ -z "$number" ]; then
  [ -z "$(entry account-id)" ] || fail "the user $account was made here and is gone. Nothing was changed. Run this with --remove first"
  [ ! -e "$home" ] && [ ! -L "$home" ] || fail "$home is left from an earlier user. Nothing was changed. Move it away, or take another name with --account"
fi
administrator
[ -n "$dry" ] || trap '"$SUDO" -k' EXIT
if [ -n "$dry" ]; then
  say "Only shown, nothing is changed. Links, the image and what the new user could reach are looked at in the real run"
elif [ -n "$at" ] && [ -z "$uuid" ]; then
  key_fits "${ids[at]}" || fail "there is a volume $volume that this script did not make. Nothing was changed"
fi

# -- The list

if [ ! -d "$folder" ]; then
  as_root "Make the folder for the list, the key and the job" /bin/mkdir -p -m 755 "$base" "$folder"
  as_root "It belongs to root" "$CHOWN" root:wheel "$base" "$folder"
fi

# -- The account

if [ -z "$number" ]; then
  # A number that no other user has and that macOS would not give by itself: with it the user is found again.
  uid=$(entry uid)
  taken=$("$DSCL" . -list /Users UniqueID) || fail "the users of this Mac could not be read"
  while [ -z "$uid" ] || [[ $taken$'\n' == *" $uid"$'\n'* ]]; do uid=$((20000 + RANDOM % 30000)); done
  note account "$account"
  note uid "$uid"
  # Group 12 is "everyone". In "staff", where macOS puts new users, it could read what other users leave open to staff.
  as_root "Make the standard user $account. macOS asks for a new password for it, then for yours. Keep the new one in your password manager" \
    "$SYSADMINCTL" -addUser "$account" -fullName "$person" -UID "$uid" -GID 12 -password - -adminUser "$("$ID" -un)" -adminPassword -
  if [ -z "$dry" ]; then
    same_user
    [ -n "$number" ] || fail "the user $account was not made. Run this again"
  fi
fi
if [ -z "$dry" ]; then
  note account-id "$guid"
  [ -d "$home" ] || fail "macOS made no home folder for $account. Sign in as it once, sign out, and run this again"
  ! "$ID" -Gn "$account" | tr ' ' '\n' | grep -qx admin || fail "the user $account is an administrator. Xinu Bot runs in a standard account"
  "$SYSADMINCTL" -secureTokenStatus "$account" 2>&1 | grep -q ENABLED ||
    fail "the user $account cannot unlock this disk after a restart. Run this and then home-setup.sh again: sudo sysadminctl -secureTokenOn $account -password - -adminUser $("$ID" -un) -adminPassword -"
fi

# What the bot's account could reach is asked as that account.
as_account() { (cd / && "$SUDO" -u "$account" "$@"); }
step "Close its home folder to everybody else" "$SUDO" -u "$account" /bin/chmod 700 "$home"
if [ -z "$dry" ]; then
  look_share
  unshare
  open=
  for other in "$USERS"/*; do
    [ -d "$other" ] || continue
    case ${other##*/} in "$account" | Shared | Guest) continue ;; esac
    # shellcheck disable=SC2016
    case $(as_account /bin/sh -c 'if test -x "$1"; then echo yes; else echo no; fi' sh "$other") in
      no) ;;
      yes) open="$open
  sudo chmod +a \"$account deny list,search,readattr,readextattr,readsecurity\" $(printf %q "$other")" ;;
      *) fail "it is not known whether $account could read $other" ;;
    esac
  done
  [ -z "$open" ] || fail "$account could read files in the home folders of other users. The app was not installed. Close them to it, which changes nothing for anybody else, and run this again:$open"
  if [ -n "$by_ssh" ]; then
    [[ $("$MEMBER" checkmembership -U "$account" -G com.apple.access_ssh) == *'is not a member'* ]] ||
      fail "$account may sign in by SSH. The app was not installed. In System Settings, Sharing, Remote Login, take it or the group that it is in off the list, and run this again"
  fi
  # shellcheck disable=SC2016
  case $(as_account /bin/sh -c 'if [ -d "$1" ] && [ -n "$(ls -A "$1")" ]; then echo yes; else echo no; fi' sh "$unlocked") in
    no) ;;
    *) fail "$unlocked holds data already, and Xinu Host would no longer see it once there is a volume. Move it away first" ;;
  esac
fi

# -- The volume

# shellcheck disable=SC2016
has_key() {
  if [ -n "$dry" ]; then [ -f "$key" ]; else root_sees '[ -f "$1" ] && [ "$(/usr/bin/wc -c < "$1")" -eq 64 ]' "$key"; fi
}
# shellcheck disable=SC2016
if [ -z "$uuid" ] && [ -z "$at" ]; then
  if ! has_key; then
    note key "$key"
    as_root "Make a secret key for the volume that only root can read" \
      /bin/sh -c 'umask 077; /usr/bin/openssl rand -hex 32 | /usr/bin/tr -d "\n" > "$1" && /bin/chmod 400 "$1"' sh "$key"
  fi
  as_root "Keep the key out of Time Machine" "$TMUTIL" addexclusion "$key"
  note volume "$volume"
  as_root "Make the encrypted volume $volume: $RESERVE_GB GB are kept free for it, and it takes $quota GB at most" \
    /bin/sh -c '[ "$(/usr/bin/wc -c < "$4")" -eq 64 ] && exec "$1" apfs addVolume "$2" APFS "$3" -stdinpassphrase -reserve "$5" -quota "$6" -nomount < "$4"' \
    sh "$DISKUTIL" "$disk" "$volume" "$key" "${RESERVE_GB}g" "${quota}g"
  if [ -z "$dry" ]; then
    volumes
    find_volume name "$volume"
    if [ -z "$at" ] || ! key_fits "${ids[at]}"; then fail "the volume was not made. Run this again"; fi
  fi
fi
if [ -n "$at" ]; then
  has_key || fail "the key of the volume $volume is gone. Its data can only come back from a backup"
  uuid=${ids[at]}
  look_where "$uuid"
else
  # Only with --dry-run.
  uuid=00000000-0000-0000-0000-000000000000
  where=
fi
note volume-id "$uuid"

# -- What opens it at each start of the Mac

# While the volume is closed this folder stands in its place, and the bot can write nothing there.
[ -d "$place" ] || as_root "Make the empty folder where the volume opens" /usr/bin/install -d -m 555 "$place"
# Read, and not taken from a command: the bash of macOS is 3.2, and ends a "$(...)" at the first bracket of a "case".
# `read` answers 1 at the end of a text, so that says nothing.
IFS= read -r -d '' first <<'END' || :
#!/bin/sh
# Opens the data volume of Xinu Bot when the Mac starts, and ends (R-561). Made by home-setup.sh; --remove takes it away.
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
END
middle=$(printf 'volume=%q\nplace=%q\nkey=%q\nlog=%q\nDISKUTIL=%q\nMOUNT=%q' "$uuid" "$place" "$key" "$log" "$DISKUTIL" "$MOUNT")
IFS= read -r -d '' last <<'END' || :
exec > "$log" 2>&1
date
look() {
  device=$("$DISKUTIL" info -plist "$volume" | plutil -extract DeviceNode raw -o - -) || return 1
  at=$("$MOUNT" | awk -v d="$device on " 'index($0, d) == 1 { sub(/ \([^(]*$/, ""); print substr($0, length(d) + 1) }')
}
n=0
while [ "$n" -le 30 ]; do
  [ "$n" -eq 0 ] || sleep 2
  n=$((n + 1))
  look || continue
  case $at in
    "$place" | "/System/Volumes/Data$place")
      echo "open"
      exit 0
      ;;
    '') ;;
    *)
      echo "it is open at $at"
      "$DISKUTIL" unmount "$volume" || continue
      ;;
  esac
  # It says no when the volume is unlocked already, so only the mount counts.
  "$DISKUTIL" apfs unlockVolume "$volume" -user disk -stdinpassphrase -nomount < "$key"
  # Nothing on the volume can become root.
  "$MOUNT" -t apfs -o nobrowse,nosuid,nodev,nofollow "$device" "$place"
  echo "try $n: mount says $?"
done
echo "the volume could not be opened"
exit 1
END
program="$first$middle"$'\n'"${last%$'\n'}"
plist="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$opener</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>"
{ /bin/sh -n <<<"$program" && plutil -lint -s - <<<"$plist"; } || fail "the job could not be written"
if [ "$(cat "$opener" 2>/dev/null)" != "$program" ] || [ "$(cat "$job" 2>/dev/null)" != "$plist" ]; then
  note job "$label"
  say "Put the program in place that opens the volume at each start ($opener), and its job ($job)"
  if [ -z "$dry" ]; then
    put 755 "$opener" "$program"
    put 644 "$job" "$plist"
    if loaded "system/$label"; then as_root "End an older one" "$LAUNCHCTL" bootout "system/$label"; fi
  fi
fi
if [ "$where" != "$place" ]; then
  [ -z "$where" ] || as_root "Close the volume, which is open at another place" "$DISKUTIL" unmount "$uuid"
  # Closing it locks it too, and locking it twice is an error.
  if [ -z "$dry" ] && [ "$("$DISKUTIL" info -plist "$uuid" | plutil -extract Locked raw -o - -)" = false ]; then
    as_root "Lock it, so that opening it proves the key" "$DISKUTIL" apfs lockVolume "$uuid"
  fi
  if [ -z "$dry" ] && loaded "system/$label"; then
    as_root "Start the job, which opens the volume in the way that each start of the Mac does" "$LAUNCHCTL" kickstart "system/$label"
  else
    as_root "Start the job, which opens the volume in the way that each start of the Mac does" "$LAUNCHCTL" bootstrap system "$job"
  fi
  if [ -z "$dry" ]; then
    n=0
    until look_where "$uuid" && [ "$where" = "$place" ]; do
      n=$((n + 1))
      [ "$n" -le 40 ] || fail "the volume did not open. The job says: $("$SUDO" /usr/bin/tail -n 5 "$log")"
      sleep 2
    done
  fi
elif ! loaded "system/$label"; then
  as_root "Tell launchd about the job" "$LAUNCHCTL" bootstrap system "$job"
fi
if [ -z "$dry" ] && [ "$(stat -f %u "$place")" = "$number" ]; then
  # The last step below was done, and the run was cut off right after it.
  note prepared "$uuid"
fi
if [ "$(entry prepared)" != "$uuid" ]; then
  # Once, before the account can reach it. Later nothing of root works on this volume.
  as_root "Leave it out of the search of the Mac" /usr/bin/touch "$place/.metadata_never_index"
  as_root "Leave it out of Time Machine" "$TMUTIL" addexclusion -v "$place"
  if [ -z "$dry" ]; then
    out=$("$SUDO" "$TMUTIL" isexcluded "$key" "$place") && [ "$(grep -c '^\[Excluded\]' <<<"$out")" -eq 2 ] ||
      fail "Time Machine would still copy the key or the volume. Give Terminal \"Full Disk Access\" in System Settings, Privacy & Security, and run this again"
  fi
  as_root "Close it to everybody else" /bin/chmod 700 "$place"
  as_root "It belongs to $account alone" "$CHOWN" "${number:-$account}:12" "$place"
  note prepared "$uuid"
fi

# -- The app

if [ $# -gt 0 ]; then
  [ -e "$app" ] || note app "$app"
  if [ -n "$dry" ]; then say "The next step checks the image, and also makes a second job of root that puts later builds in place after you confirmed them"; fi
  step "Check the image and put Xinu Host in place" "$installer" --account "$account" "$@"
else
  say "No image was given, so the app was left out"
fi

if [ -n "$dry" ]; then
  say "Nothing was changed"
  exit 0
fi
say "Done. What was made is in $list"
say "The key of the volume has no copy, and until you turn on the backup in \"Set up\" on the phone nothing can bring the data back"
say "Now sign in as $person, open Xinu Host, and follow its Setup. Then lock the screen and do not sign out"
say "After each restart somebody has to sign in at this Mac as $person. Until then nothing of it runs"
