#!/bin/bash
# Makes this Mac the home of Xinu Bot: a user account of its own, a locked volume for its data that opens when the Mac
# starts, and the app. With enough room also a second volume, for the bot's own Mac (a virtual one). It is for a Mac that does other work too (docs/operations/shared-mac.md, R-560 to R-562).
#
# An administrator runs it at the Mac and types passwords only where macOS asks for them.
#
#   scripts/home-setup.sh [--dry-run] [--account <name>] [<disk image of Xinu Host> [release.json]]
#   scripts/home-setup.sh --remove [--dry-run] [--account <name>]
#
# --dry-run prints every step and changes nothing. A second run finds what is done and goes on with the rest, also with the
# second volume once there is room for it. Without an image the app is left out.
#
# Everything it makes is written into one list first. --remove takes away what is on that list, found again by an identity
# that nothing else has, and nothing else. It asks before it changes anything. When something is unreadable, missing or
# there twice, it stops and says so. The key of the volumes goes last, once they are seen to be gone.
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
VAR=/private/var
# The owner of the folders that root works in.
ROOT=0
# What the data may use, and how much of it is kept free for it even when others fill the disk. What the volume of the bot's
# own Mac may use: all of it is kept free, because a write that finds no room harms the disk of that Mac. What the others have
# left when the bot uses all of that. The data comes first: macOS cannot change the limit or the reserve of a volume later, so
# the bot's own Mac has a volume of its own, and that is made whole or not yet. It gets MAC_GB at least, and a third of what
# is free where that is more, up to MAC_MOST_GB: nobody can make it larger later.
DATA_GB=40
RESERVE_GB=20
MAC_GB=64
MAC_MOST_GB=250
OTHERS_GB=100

here=$(cd "$(dirname "$0")" && pwd)
say() { echo "home-setup: $1"; }
fail() {
  echo "home-setup: $1" >&2
  exit 1
}
# True until the first step was done.
unchanged="Nothing was changed"
# What is in the way, each with the one thing to do about it. All of it is told at once, before anybody types a password.
ways=()
way() { ways+=("$1"); }
clear_way() {
  local one n=0
  [ "${#ways[@]}" -gt 0 ] || return 0
  echo "home-setup: this cannot begin yet. $unchanged, and no password was asked for. What to do first, all of it:" >&2
  for one in "${ways[@]}"; do
    n=$((n + 1))
    echo "  $n. $one" >&2
  done
  echo "home-setup: then run the same command again" >&2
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
mac_volume="$volume-mac"
base="$LIBRARY/Application Support/XinuHome"
folder="$base/$account"
list="$folder/installed.txt"
key="$folder/volume.key"
opener="$folder/open-volume"
log="$folder/open-volume.log"
# Where the volumes open. Only root can write above it. Xinu Host looks for its data here (DataRoot.swift).
place="$folder/data"
mac_place="$folder/mac"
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
  unchanged="Nothing more was changed"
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
# What a folder of others holds. One that cannot be read is no empty one, and gives no answer.
# shellcheck disable=SC2016
holds='[ -d "$1" ] && { all=$(/bin/ls -A "$1") || exit 1; } && [ -n "$all" ]'
me=$("$ID" -un)
# Whether this Mac asks its administrators for a password at all. What was typed a moment ago in this window does not count.
asks_me() { ! "$SUDO" -k -n -v 2>/dev/null; }
# sudo remembers a password for some minutes. It forgets it first, so that the question comes when it was announced, and again
# at the end, however this ends.
keeper=
administrator() {
  [ -z "$dry" ] || return 0
  { "$SUDO" -k && "$SUDO" -p "Your own password, the one of $me: " -v; } ||
    fail "macOS did not take the password of $me. $unchanged. Run this again and type the password that you sign in with"
  trap '[ -z "$keeper" ] || kill "$keeper" 2>/dev/null || true; "$SUDO" -k' EXIT
  # So that no other question comes, however long somebody thinks about an answer or the app takes. It ends with this script,
  # and without a word of bash about it.
  (while kill -0 $$ 2>/dev/null && "$SUDO" -n -v; do sleep 50; done) </dev/null >/dev/null 2>&1 8<&- &
  keeper=$!
  disown "$keeper"
}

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
look_where() { where=$(open_at "$1") || fail "it is not known where the volume $1 is open. Nothing more was changed"; }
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
    fail "there is a user $account that this script did not make. $unchanged. Take another name with --account"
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
# Whether launchd has it. macOS answers 113 when a job is not there and 112 when nobody has that session. Anything else is no
# answer.
is_there() {
  case $1 in
    0) return 0 ;;
    112 | 113) return 1 ;;
    *) fail "launchd does not say whether $2 is there (its answer is $1). $unchanged. Run this again, or restart this Mac first" ;;
  esac
}
loaded() {
  local answer=0
  "$LAUNCHCTL" print "$1" >/dev/null 2>&1 || answer=$?
  is_there "$answer" "$1"
}
# What it takes to keep a volume out of Time Machine and to delete a user. Without it this file cannot be read, and nobody has
# to be asked for a password to see that.
look_permission() {
  local file="$LIBRARY/Application Support/com.apple.TCC/TCC.db"
  [ ! -e "$file" ] || /usr/bin/head -c 1 "$file" >/dev/null 2>&1 ||
    way "Terminal may not see the whole disk yet. Open System Settings, Privacy & Security, Full Disk Access, switch on Terminal, and quit Terminal once. When all is done you can switch it off again"
}
# Only for a folder that root alone can change.
held() {
  local owner mode acl
  [ ! -L "$1" ] && [ -d "$1" ] || fail "$1 is not a folder. Nothing was changed"
  read -r owner mode < <(stat -f '%u %Lp' "$1") || fail "$1 could not be read. Nothing was changed"
  acl=$(ls -lde "$1") || fail "$1 could not be read. Nothing was changed"
  if [ "$owner" != "$ROOT" ] || [ $((8#$mode & 8#22)) -ne 0 ] || [[ $acl == *' allow '* ]]; then
    way "Others than root may change $1, and a program of root would lie in it. Close it with this line: sudo chown root \"$1\"; sudo chmod -N \"$1\"; sudo chmod go-w \"$1\""
  fi
}
of_disk() { "$DISKUTIL" info -plist /System/Volumes/Data | plutil -extract "$1" raw -o - -; }

# One at a time. The lock ends with this process, however it ends.
exec 8<"$LIBRARY"
/usr/bin/lockf -s -t 0 8 || fail "this runs already, in another window. $unchanged"
read_list
disk=$(of_disk APFSContainerReference) && [[ $disk =~ ^disk[0-9]+$ ]] || fail "the disk of this Mac could not be read"
volumes

if [ -n "$remove" ]; then
  # -- Everything is looked at and asked before the first change

  [ -n "$entries" ] || fail "nothing of Xinu Bot was set up here for $account"
  # The volumes, each with its size and where it is open. The list has a word of its own for the second.
  doomed=("" "") sizes=("" "") opens=("" "") called=("" "") lost=("" "") unproven=()
  find_doomed() {
    local n=$1 word=$2 name=$3 id
    id=$(entry "${word}volume-id")
    if [ -n "$id" ]; then
      find_volume id "$id"
      if [ -z "$at" ] && [ "$(entry "${word}deleting")" != "$id" ]; then lost[n]=$id; fi
    else
      find_volume name "$name"
      [ -n "$at" ] || return 0
      [ -n "$(entry "${word}volume")" ] || fail "there is a volume $name that this script did not make. Nothing was changed"
      id=${ids[at]}
      unproven+=("$id")
    fi
    [ -n "$at" ] || return 0
    look_where "$id"
    doomed[n]=$id sizes[n]=$((used[at] / 1000000)) opens[n]=$where called[n]=${names[at]}
  }
  find_doomed 0 "" "$volume"
  find_doomed 1 mac- "$mac_volume"

  same_user
  uid=$(entry uid)
  if [ -n "$number" ]; then
    if [ "$("$DSCL" . -read "/Users/$account" NFSHomeDirectory)" != "NFSHomeDirectory: $home" ] || [ -L "$home" ]; then
      fail "the home folder of $account is not at $home. Nothing was changed"
    fi
    # Also behind a locked screen. Its loginwindow can be seen without a password; launchd is asked once there is one.
    ! running -u "$number" -x loginwindow || way "$person is signed in. Choose $person at the lock screen, sign in, and sign out with the Apple menu"
    look_share
  elif [ -n "$(entry account-id)" ] && [[ $("$DSCL" . -search /Users GeneratedUID "$(entry account-id)") == *GeneratedUID* ]]; then
    fail "the user $account has another name now. Nothing was changed. Name it $account again"
  fi
  mounts=$("$MOUNT") || fail "it is not known what is open on this Mac. Nothing was changed"
  for spot in "$home/" "$place/" "$mac_place/"; do
    [[ $mounts != *" on $spot"* && $mounts != *" on /System/Volumes/Data$spot"* ]] ||
      way "Something else is open inside ${spot%/}. Eject it in Finder, or restart this Mac"
  done
  # And right at the two places, over the volume or in its stead.
  look_over() {
    local spot=$1 line n=0
    [ "$2" != "$spot" ] || n=-1
    while IFS= read -r line; do
      case $line in *" on $spot ("* | *" on /System/Volumes/Data$spot ("*) n=$((n + 1)) ;; esac
    done <<<"$mounts"
    [ "$n" -le 0 ] || way "Something else is open at $spot. Eject it in Finder, or restart this Mac"
  }
  look_over "$place" "${opens[0]}"
  look_over "$mac_place" "${opens[1]}"
  inside=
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
    way "install-mac.sh has to lie beside this script. Take the whole kit of the release"
  fi
  if [ -n "$(entry app)" ] && [ -e "$app" ]; then
    if [ -L "$app" ] || ! plutil -extract XinuPlaceId raw -o - "$app/Contents/Info.plist" >/dev/null 2>&1; then
      fail "$app is not the app that was installed. Nothing was changed"
    fi
    ! running -x 'Xinu Host' || way "Xinu Host is open. Quit it"
  fi
  look_permission
  clear_way

  administrator
  if [ -n "$number" ] && [ -z "$dry" ]; then
    # shellcheck disable=SC2016
    answer=$("$SUDO" /bin/sh -c '"$1" print "$2" >/dev/null 2>&1; echo "$?"' sh "$LAUNCHCTL" "gui/$number") || answer=
    # Without a session it also says 125, once something ran for the user. Then its loginwindow decides, which root sees.
    if [ "$answer" = 125 ]; then
      answer=0
      "$SUDO" "$PGREP" -q -u "$number" -x loginwindow || answer=$?
      [ "$answer" -ne 1 ] || answer=112
    fi
    ! is_there "${answer:-none}" "a session of $account" || fail "$person is signed in. Nothing was changed. Sign it out, or restart this Mac"
  fi
  # shellcheck disable=SC2016
  if [ -z "$dry" ]; then
    # Cut off before its identity was noted: the key says whether it is ours.
    if [ "${#unproven[@]}" -gt 0 ]; then
      for id in "${unproven[@]}"; do
        key_fits "$id" || fail "there is a volume $volume, or $mac_volume, that this script did not make. Nothing was changed"
      done
    fi
    if [ "${opens[0]}" != "$place" ] && root_sees "$holds" "$place"; then
      fail "$place holds data although the volume is not open there. Nothing was changed"
    fi
    if [ "${opens[1]}" != "$mac_place" ] && root_sees "$holds" "$mac_place"; then
      fail "$mac_place holds data although the volume is not open there. Nothing was changed"
    fi
    if root_sees "$holds" "$unlocked"; then
      fail "$unlocked holds data that is not on the volume. Nothing was changed. Move it away or delete it first"
    fi
    if root_sees '[ -d "$1" ]' "$home"; then
      inside=$("$SUDO" /bin/ls -Aq "$home") || fail "$home could not be read. Nothing was changed"
    fi
  fi

  say "This takes away everything that was set up for $account, for good:"
  [ -z "${doomed[0]}" ] || echo "  - the volume ${called[0]} with all that Xinu Bot knows (${sizes[0]} MB, the room kept free for it included)"
  [ -z "${doomed[1]}" ] || echo "  - the volume ${called[1]} with the bot's own Mac (${sizes[1]} MB)"
  [ -z "${lost[0]}" ] || echo "  - THE KEY OF A VOLUME THAT IS NOT ON THIS MAC NOW: ${lost[0]}, with all that Xinu Bot knows. If you deleted that volume, go on. If it lies on another disk, attach that disk and run this again: without the key nobody can read it"
  [ -z "${lost[1]}" ] || echo "  - the key of another volume that is not on this Mac now: ${lost[1]}, with the bot's own Mac"
  [ -z "$number" ] || echo "  - the user $account with its passwords and the home folder $home. In it: ${inside//$'\n'/, }"
  [ -z "$(entry app)" ] || echo "  - the app $app"
  [ -z "$uid" ] || echo "  - what macOS keeps for $account outside of its home folder: temporary files, timetables and mail"
  echo "  - the jobs of root for it, the key and the list in $folder"
  echo "  Without a backup nobody can bring the data back."
  if [ -n "$dry" ]; then
    say "It would ask now, and go on only after the name $account was typed"
  else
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

  # They lie outside of the home folder. A timetable and a mail belong to a name and not to a number: the next account of
  # that name would get them.
  # shellcheck disable=SC2016
  forget_timetables() {
    as_root "Take away the timetables and the mail of $account" /bin/sh -c '
      /bin/rm -f "$1/at/tabs/$2" "$1/mail/$2" || exit 1
      [ ! -d "$1/at/jobs" ] || /usr/bin/find "$1/at/jobs" -type f -user "$3" -delete' sh "$VAR" "$account" "$uid"
  }
  # macOS gives each account a folder for temporary files and caches, outside of its home folder and of the volumes. Only root
  # can change the two folders above it. It is found by the number on the list, once nobody has that number any more.
  # What could not be deleted is named at the end, and why is said at once: the last lines are enough.
  rest=
  forget_temporary() {
    local all
    all=$("$DSCL" . -list /Users UniqueID) && [[ $all == *root* ]] || fail "the users of this Mac could not be read. Nothing more was changed"
    if [ -z "$dry" ] && [[ $all$'\n' == *" $uid"$'\n'* ]]; then return 0; fi
    # shellcheck disable=SC2016
    as_root "Take away the temporary files of $account" /bin/sh -c '
      /usr/bin/find "$1/folders" -mindepth 2 -maxdepth 2 -type d -user "$2" -exec /bin/rm -rfx {} + 2>&1 | /usr/bin/tail -n 3 >&2; exit 0' sh "$VAR" "$uid"
    [ -z "$dry" ] || return 0
    rest=$("$SUDO" /usr/bin/find "$VAR/folders" -mindepth 2 -maxdepth 2 -type d -user "$uid") ||
      fail "$VAR/folders could not be read. Nothing more was changed. Run this again"
  }
  if [ -n "$number" ]; then
    # First, as they could start something again at any minute.
    forget_timetables
    n=0
    while [ -z "$dry" ] && running -U "$number"; do
      [ "$n" -gt 0 ] || say "End what still runs for $account"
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
  delete_volume() {
    local id=${doomed[$1]} word=$2 where=${opens[$1]} place=$3 text=$4
    [ -n "$id" ] || return 0
    note "${word}volume-id" "$id"
    note "${word}deleting" "$id"
    if [ -n "$where" ]; then
      if [ "$where" = "$place" ] && [ -z "$dry" ]; then
        "$SUDO" "$TMUTIL" removeexclusion -v "$place" ||
          say "Time Machine keeps the identity of the volume on the list of what it leaves out. That does no harm"
      fi
      as_root "Close the volume of $text" "$DISKUTIL" unmount "$id"
    fi
    as_root "Delete the volume of $text" "$DISKUTIL" apfs deleteVolume "$id"
    [ -z "$dry" ] || return 0
    volumes
    find_volume id "$id"
    [ -z "$at" ] || fail "the volume $id is still there, so its key stays. Run this again"
  }
  delete_volume 1 mac- "$mac_place" "the bot's own Mac"
  delete_volume 0 "" "$place" "all its data"
  if [ -n "$number" ]; then
    unshare
    as_root "Delete the user $account and its home folder" "$SYSADMINCTL" -deleteUser "$account"
    if [ -z "$dry" ]; then
      look_user
      [ -z "$number" ] && [ ! -e "$home" ] ||
        fail "macOS did not delete the user $account whole. Give Terminal \"Full Disk Access\" in System Settings, Privacy & Security, and run this again"
    fi
  fi
  # Again, as what ran a moment ago could have written new ones. Now nobody can.
  if [ -n "$uid" ]; then
    forget_timetables
    forget_temporary
  fi
  # The key goes now, and the list after it: until then this can be run again and finds the rest.
  for spot in "$place" "$mac_place"; do
    if [ -d "$spot" ]; then as_root "Take away the empty folder where a volume opened" /bin/rmdir "$spot"; fi
  done
  as_root "Take away the key" /bin/rm -f "$opener" "$opener.new" "$log" "$key"
  as_root "Take away the list" /bin/rm -f "$list" "$list.new"
  as_root "Take away the folder" /bin/rmdir "$folder"
  # Another account may have its own beside it.
  if [ -z "$dry" ] && [ -z "$(ls -A "$base")" ]; then as_root "And the one above it" /bin/rmdir "$base"; fi
  if [ -n "$dry" ]; then say "Nothing was changed"; else say "Everything on that list is gone"; fi
  reader="$LIBRARY/Application Support/Xinu Bot/models"
  if [ -d "$reader" ]; then
    say "What stays is the reader, $(du -sh "$reader" 2>/dev/null | cut -f 1 | tr -d ' ') that every Xinu Bot of this Mac shares. If there is no other one: sudo rm -r $(printf %q "$reader")"
  fi
  if [ -n "$rest" ]; then say "A part of the temporary files of $account could not be deleted and stays too: ${rest//$'\n'/, }"; fi
  if [ -z "$number" ] && [ -z "$dry" ] && [ -e "$home" ]; then say "$home stays too. It is no longer the home folder of a user that this script made"; fi
  exit 0
fi

# -- What must be so before anything is made: one look at all of it, before the first password

"$FDESETUP" isactive >/dev/null || way "FileVault is off, and the key of the volume will lie on this disk. Open System Settings, Privacy & Security, FileVault, and turn it on"
has_token() { "$SYSADMINCTL" -secureTokenStatus "$1" 2>&1 | grep -q ENABLED; }
if [[ " $("$ID" -Gn) " != *' admin '* ]]; then
  way "$me is no administrator of this Mac. Sign in as one, and type the same there"
elif ! has_token "$me"; then
  way "$me cannot unlock this disk after a restart, so it cannot give Xinu Bot the right to. Sign in as the administrator who turned FileVault on, and type the same there"
fi
look_permission
if [ $# -gt 0 ]; then
  if [ ! -f "$1" ]; then
    way "There is no such image: $1. Go to the folder where it lies, with cd"
  elif [ ! -f "${2:-"$(dirname "$1")/release.json"}" ]; then
    way "release.json is missing. Download it into the folder of the image"
  elif [ ! -x "$installer" ] || [ ! -x "$here/verify-release.sh" ]; then
    way "install-mac.sh and verify-release.sh have to lie beside this script. Take the whole kit of the release"
  elif ! grep -q -- '--account <name>' "$installer"; then
    way "The install-mac.sh beside this script is too old for it. Take the whole kit of one release"
  # It checks the release, whether the app is open, and the room for what it fetches. The real run looks at all of it again.
  # What it starts does not get the lock of this script: it could live longer.
  elif say "Looking at the image. This takes a moment" && ! said=$("$installer" --dry-run "$@" 2>&1 8<&-); then
    way "The app of this image cannot be installed now. This is why: ${said//$'\n'/; }"
  fi
fi
for part in "$LIBRARY" "$LIBRARY/Application Support" "$LIBRARY/LaunchDaemons"; do held "$part"; done
for part in "$base" "$folder"; do [ ! -e "$part" ] || held "$part"; done
# What the installer can only look at when it knows the account, and that is not made yet.
if [ $# -gt 0 ]; then
  [ ! -e "$LIBRARY/PrivilegedHelperTools" ] || held "$LIBRARY/PrivilegedHelperTools"
  for placer in "$LIBRARY/LaunchDaemons/"*.place.*.plist; do
    [ "$(plutil -extract ProgramArguments.2 raw -o - "$placer" 2>/dev/null)" = "$app" ] || continue
    of=${placer%.plist}
    of=${of##*.}
    [ "$of" = "$(entry uid)" ] ||
      way "The app $app belongs to the account with the number $of already, and one app belongs to one account. To give it to Xinu Bot's, run this first: $(printf %q "$installer") --remove $of"
  done
fi
[ -z "$(entry deleting)$(entry mac-deleting)" ] || fail "taking it away was begun and not ended. Run this with --remove first"

# The volume with this word on the list: `at`, or nothing when it is still to be made.
find_ours() {
  local id
  id=$(entry "$1volume-id")
  if [ -n "$id" ]; then
    find_volume id "$id"
    [ -n "$at" ] || fail "the volume $id is on the list and not on this Mac. $unchanged. If it lies on another disk, attach that disk. If it is gone for good, run this with --remove and then once more"
  else
    find_volume name "$2"
    [ -z "$at" ] || [ -n "$(entry "$1volume")" ] || fail "there is a volume $2 already, and this script did not make it. $unchanged. Take another name with --account"
  fi
}
find_ours mac- "$mac_volume"
mac_at=$at
find_ours "" "$volume"
data_at=$at
free=$(of_disk APFSContainerFree) && [[ $free =~ ^[0-9]+$ ]] || fail "the free disk could not be read"
free=$((free / 1000000000))
# What the data may still take from what is free now. What is kept free for it counts as used.
coming=$DATA_GB
if [ -n "$data_at" ]; then
  coming=$((DATA_GB - used[data_at] / 1000000000))
  [ "$coming" -ge 0 ] || coming=0
elif [ "$free" -lt $((OTHERS_GB + DATA_GB)) ]; then
  way "Only $free GB of the disk are free, and $((OTHERS_GB + DATA_GB)) are needed: $DATA_GB for what Xinu Bot knows and makes, and $OTHERS_GB that stay for the other work of this Mac. Make room for $((OTHERS_GB + DATA_GB - free)) GB more"
fi
# One line for whoever runs this, said at the end.
later=
if [ -z "$mac_at" ] && [ "$free" -lt $((OTHERS_GB + coming + MAC_GB)) ]; then
  later="Xinu Bot gets its $DATA_GB GB, and a Mac of its own later: that takes $MAC_GB GB more, and $free GB of the disk are free where $((OTHERS_GB + coming + MAC_GB)) are needed. All else works without it. Run this again when there is room; it needs your password then too, because only an administrator can make a volume"
fi

# This one number is the reserve and the limit. What stays for the others and for the data is not touched by it.
mac_gb=$((free / 3))
[ "$mac_gb" -le $((free - OTHERS_GB - coming)) ] || mac_gb=$((free - OTHERS_GB - coming))
[ "$mac_gb" -le "$MAC_MOST_GB" ] || mac_gb=$MAC_MOST_GB
[ "$mac_gb" -ge "$MAC_GB" ] || mac_gb=$MAC_GB

# Every user may sign in from afar where the group that says who may is missing.
by_ssh=
if loaded system/com.openssh.sshd; then
  by_ssh=1
  "$DSCL" . -read /Groups/com.apple.access_ssh RecordName >/dev/null 2>&1 ||
    way "Every user of this Mac may sign in by SSH, and so could Xinu Bot's. Open System Settings, General, Sharing, Remote Login (the i beside it), choose \"Only these users\", and keep your administrators on that list"
fi

same_user
if [ -z "$number" ]; then
  [ -z "$(entry account-id)" ] || fail "the user $account was made here and is gone. Nothing was changed. Run this with --remove first"
  [ ! -e "$home" ] && [ ! -L "$home" ] || way "$home is left from an earlier user. Move it away, or take another name with --account"
fi
# The homes that every user may enter show it by themselves. Whatever else lets the account in is asked as that account, later.
wide=
for other in "$USERS"/*; do
  [ -d "$other" ] || continue
  case ${other##*/} in "$account" | Shared | Guest) continue ;; esac
  # Of the folder itself, also where a link leads to it.
  mode=$(stat -L -f %Lp "$other") || fail "$other could not be read. $unchanged"
  acl=$(ls -lde "$other/") || fail "$other could not be read. $unchanged"
  if [ $((8#$mode & 1)) -ne 0 ] && { [ -z "$number" ] || [[ $acl != *"user:$account deny "*search* ]]; }; then
    wide+=" $(printf %q "$other")"
  fi
done
[ -z "$wide" ] || way "Every user of this Mac may enter these home folders, and so could Xinu Bot. Close them with this line:
     sudo chmod o-x$wide
     Users of the group \"staff\", which macOS puts people in, can still enter. A service with an account of its own, such as a web server or a database, no longer reaches files in there. The way back is the same line with o+x"
clear_way

# Which passwords come, said once and before the first of them.
own="your own password, the one of $me, with which you sign in to this Mac"
asks=()
if asks_me; then
  asks=("$own")
  own="your own once more"
fi
if [ -z "$number" ]; then
  asks+=("a NEW password, which you make up for Xinu Bot. Not your own! Take a long one and keep it in your password manager: at the start of this Mac it opens the whole disk"
    "$own" "the new one of Xinu Bot once more")
elif ! has_token "$account"; then
  asks+=("$own" "the one of Xinu Bot")
fi
case ${#asks[@]} in
  0) say "You will be asked for no password" ;;
  1) say "You will be asked for 1 password. Nothing shows while you type:" ;;
  *) say "You will be asked for ${#asks[@]} passwords, in this order. Nothing shows while you type:" ;;
esac
n=0
while [ "$n" -lt "${#asks[@]}" ]; do
  echo "  $((n + 1)). ${asks[n]}"
  n=$((n + 1))
done
administrator
if [ -n "$dry" ]; then
  say "Only shown, nothing is changed. Links, and what the new user could reach, are looked at in the real run"
else
  if [ -n "$data_at" ] && [ -z "$(entry volume-id)" ] && ! key_fits "${ids[data_at]}"; then
    fail "there is a volume $volume that this script did not make. Nothing was changed"
  fi
  if [ -n "$mac_at" ] && [ -z "$(entry mac-volume-id)" ] && ! key_fits "${ids[mac_at]}"; then
    fail "there is a volume $mac_volume that this script did not make. Nothing was changed"
  fi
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
  as_root "Make the standard user $account. macOS warns that it cannot use FDE, which the next step repairs. Its question \"User password:\" wants the NEW password of Xinu Bot, not yours" \
    "$SYSADMINCTL" -addUser "$account" -fullName "$person" -UID "$uid" -GID 12 -password -
  if [ -z "$dry" ]; then
    same_user
    [ -n "$number" ] || fail "the user $account was not made. Run this again"
  fi
fi
if [ -z "$dry" ]; then
  note account-id "$guid"
  [ -d "$home" ] || fail "macOS made no home folder for $account. Sign in as it once, sign out, and run this again"
  ! "$ID" -Gn "$account" | tr ' ' '\n' | grep -qx admin || fail "the user $account is an administrator. Xinu Bot runs in a standard account"
fi
# macOS gives this right only for the password of one who has it, together with that of the one who gets it.
# Its answer is 0 also when it refused, so the right is looked for afterwards, and the reason in what it said. Its questions go
# to the window as before.
said=
heard() { { said=$("$@" 2>&1 >&5 | /usr/bin/tee /dev/fd/6); } 5>&1 6>&2; }
if [ -n "$dry" ] || ! has_token "$account"; then
  # It takes an empty password too, if somebody only pressed Return.
  [ -n "$dry" ] || ! "$DSCL" . -authonly "$account" "" >/dev/null 2>&1 ||
    fail "the new password of Xinu Bot is empty, and it would open the whole disk at the start of this Mac. Give it a long one with this line, and run this again: sudo passwd $account"
  give=("$SYSADMINCTL" -secureTokenOn "$account" -password - -adminUser "$me" -adminPassword -)
  [ -n "$dry" ] || give=(heard "${give[@]}")
  step "Let Xinu Bot unlock this disk after a restart. First comes the question for your own password ($me), then the one for the new password of Xinu Bot" "${give[@]}"
  if [ -z "$dry" ] && ! has_token "$account"; then
    # The first is for the password of the new user, the second for that of the administrator.
    [[ $said == *'Incorrect password'* || $said == *'not permitted without secure token unlock'* ]] ||
      fail "macOS did not give Xinu Bot the right to unlock this disk. The lines above say why, and it was not a password, so typing them again does not help. Stop here and pass those lines on to whoever helps you with Xinu Bot. Nothing more was changed"
    fail "Xinu Bot cannot unlock this disk yet, so one of the two passwords was not the right one. Run this again, and it asks for them once more. If you no longer know the one that you made up for Xinu Bot, give it a new one first: sudo passwd $account"
  fi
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
  case $(as_account /bin/sh -c "if $holds; then echo yes; else echo no; fi" sh "$unlocked") in
    no) ;;
    yes) fail "$unlocked holds data already, and Xinu Host would no longer see it once there is a volume. Move it away first" ;;
    *) fail "it is not known whether $unlocked holds data" ;;
  esac
fi

# -- The volumes

# shellcheck disable=SC2016
has_key() {
  if [ -n "$dry" ]; then [ -f "$key" ]; else root_sees '[ -f "$1" ] && [ "$(/usr/bin/wc -c < "$1")" -eq 64 ]' "$key"; fi
}
# One key opens both. It is there before the first of them.
# shellcheck disable=SC2016
if [ -z "$data_at" ]; then
  if ! has_key; then
    note key "$key"
    as_root "Make a secret key for the volume that only root can read" \
      /bin/sh -c 'umask 077; /usr/bin/openssl rand -hex 32 | /usr/bin/tr -d "\n" > "$1" && /bin/chmod 400 "$1" && /bin/sync' sh "$key"
  fi
  as_root "Keep the key out of Time Machine" "$TMUTIL" addexclusion "$key"
fi
# Sets `made` to the identity of the volume with this word on the list, and makes it when it is not there.
made=
# shellcheck disable=SC2016
volume_of() {
  local word=$1 name=$2 text=$3
  shift 3
  # The numbers of the volumes are others once one was made.
  if [ -z "$dry" ]; then volumes; fi
  find_ours "$word" "$name"
  if [ -z "$at" ]; then
    note "${word}volume" "$name"
    as_root "$text" \
      /bin/sh -c 'key=$1 && shift && [ "$(/usr/bin/wc -c < "$key")" -eq 64 ] && exec "$@" < "$key"' \
      sh "$key" "$DISKUTIL" apfs addVolume "$disk" APFS "$name" -stdinpassphrase "$@" -nomount
    if [ -n "$dry" ]; then
      made=00000000-0000-0000-0000-000000000000
      note "${word}volume-id" "$made"
      return 0
    fi
    volumes
    find_volume name "$name"
    if [ -z "$at" ] || ! key_fits "${ids[at]}"; then fail "the volume was not made. Run this again"; fi
  fi
  has_key || fail "the key of the volume $name is gone. Its data can only come back from a backup"
  made=${ids[at]}
  note "${word}volume-id" "$made"
}
volume_of "" "$volume" "Make the encrypted volume $volume for the data: $RESERVE_GB GB are kept free for it, and it takes $DATA_GB GB at most" \
  -reserve "${RESERVE_GB}g" -quota "${DATA_GB}g"
uuid=$made
mac_uuid=
if [ -n "$mac_at" ] || [ -z "$later" ]; then
  volume_of mac- "$mac_volume" "Make the encrypted volume $mac_volume for the bot's own Mac: $mac_gb GB are kept free for it, and it takes no more" \
    -reserve "${mac_gb}g" -quota "${mac_gb}g"
  mac_uuid=$made
fi

# -- What opens them at each start of the Mac

# While a volume is closed this folder stands in its place, and the bot can write nothing there.
[ -d "$place" ] || as_root "Make the empty folder where the volume opens" /usr/bin/install -d -m 555 "$place"
[ -z "$mac_uuid" ] || [ -d "$mac_place" ] ||
  as_root "Make the empty folder where the volume of the bot's own Mac opens" /usr/bin/install -d -m 555 "$mac_place"
# Read, and not taken from a command: the bash of macOS is 3.2, and ends a "$(...)" at the first bracket of a "case".
# `read` answers 1 at the end of a text, so that says nothing.
IFS= read -r -d '' first <<'END' || :
#!/bin/sh
# Opens the volumes of Xinu Bot when the Mac starts, and ends (R-561). Made by home-setup.sh; --remove takes it away.
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
END
middle=$(printf 'key=%q\nlog=%q\nDISKUTIL=%q\nMOUNT=%q' "$key" "$log" "$DISKUTIL" "$MOUNT")
IFS= read -r -d '' last <<'END' || :
exec > "$log" 2>&1
date
look() {
  device=$("$DISKUTIL" info -plist "$volume" | plutil -extract DeviceNode raw -o - -) || return 1
  at=$("$MOUNT" | awk -v d="$device on " 'index($0, d) == 1 { sub(/ \([^(]*$/, ""); print substr($0, length(d) + 1) }')
}
open_volume() {
  volume=$1
  place=$2
  n=0
  while [ "$n" -le 30 ]; do
    [ "$n" -eq 0 ] || sleep 2
    n=$((n + 1))
    look || continue
    case $at in
      "$place" | "/System/Volumes/Data$place")
        echo "$place is open"
        return 0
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
  echo "$place could not be opened"
  return 1
}
# The data first, and each of them whatever became of the other.
bad=0
END
calls=$(printf 'open_volume %q %q || bad=1' "$uuid" "$place")
[ -z "$mac_uuid" ] || calls+=$'\n'$(printf 'open_volume %q %q || bad=1' "$mac_uuid" "$mac_place")
program="$first$middle"$'\n'"$last$calls"$'\n'"exit \"\$bad\""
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
  say "Put the program in place that opens what is locked at each start ($opener), and its job ($job)"
  if [ -z "$dry" ]; then
    put 755 "$opener" "$program"
    put 644 "$job" "$plist"
    if loaded "system/$label"; then as_root "End an older one" "$LAUNCHCTL" bootout "system/$label"; fi
  fi
fi
# Whether the job has to open this volume. It is closed and locked before, so that opening it proves the key.
shut=
must_open() {
  [ -n "$1" ] || return 0
  if [ -n "$dry" ] && [[ $1 == 00000000-* ]]; then
    shut=1
    return 0
  fi
  look_where "$1"
  [ "$where" != "$2" ] || return 0
  shut=1
  [ -z "$where" ] || as_root "Close the volume, which is open at another place" "$DISKUTIL" unmount "$1"
  # Closing it locks it too, and locking it twice is an error.
  if [ -z "$dry" ] && [ "$("$DISKUTIL" info -plist "$1" | plutil -extract Locked raw -o - -)" = false ]; then
    as_root "Lock it, so that opening it proves the key" "$DISKUTIL" apfs lockVolume "$1"
  fi
}
must_open "$uuid" "$place"
must_open "$mac_uuid" "$mac_place"
if [ -n "$shut" ]; then
  if [ -z "$dry" ] && loaded "system/$label"; then
    as_root "Start the job, which opens what is locked in the way that each start of the Mac does" "$LAUNCHCTL" kickstart "system/$label"
  else
    as_root "Start the job, which opens what is locked in the way that each start of the Mac does" "$LAUNCHCTL" bootstrap system "$job"
  fi
elif ! loaded "system/$label"; then
  as_root "Tell launchd about the job" "$LAUNCHCTL" bootstrap system "$job"
fi
prepare() {
  local word=$1 id=$2 place=$3 n=0
  [ -n "$id" ] || return 0
  if [ -z "$dry" ]; then
    until look_where "$id" && [ "$where" = "$place" ]; do
      n=$((n + 1))
      [ "$n" -le 40 ] || fail "the volume did not open. The job says: $("$SUDO" /usr/bin/tail -n 5 "$log")"
      sleep 2
    done
    # The last step below was done, and the run was cut off right after it.
    if [ "$(stat -f %u "$place")" = "$number" ]; then note "${word}prepared" "$id"; fi
  fi
  [ "$(entry "${word}prepared")" != "$id" ] || return 0
  # Once, before the account can reach it. Later nothing of root works on this volume.
  as_root "Leave it out of the search of the Mac" /usr/bin/touch "$place/.metadata_never_index"
  as_root "Leave it out of Time Machine" "$TMUTIL" addexclusion -v "$place"
  if [ -z "$dry" ]; then
    # The key was left out when it was made. Where that did not last it is done again.
    [[ $("$SUDO" "$TMUTIL" isexcluded "$key") == '[Excluded]'* ]] || as_root "Keep the key out of Time Machine" "$TMUTIL" addexclusion "$key"
    out=$("$SUDO" "$TMUTIL" isexcluded "$key" "$place") && [ "$(grep -c '^\[Excluded\]' <<<"$out")" -eq 2 ] ||
      fail "Time Machine would still copy the key or the volume. Give Terminal \"Full Disk Access\" in System Settings, Privacy & Security, and run this again"
  fi
  as_root "Close it to everybody else" /bin/chmod 700 "$place"
  as_root "It belongs to $account alone" "$CHOWN" "${number:-$account}:12" "$place"
  note "${word}prepared" "$id"
}
prepare "" "$uuid" "$place"
prepare mac- "$mac_uuid" "$mac_place"

# -- The app

if [ $# -gt 0 ]; then
  [ -e "$app" ] || note app "$app"
  if [ -n "$dry" ]; then say "The next step checks the image, and also makes a second job of root that puts later builds in place after you confirmed them"; fi
  [ -n "$dry" ] || say "The app comes now. The first time about 2.7 GB are fetched for it, which takes some minutes. You need not stay"
  # Without the lock, as above. For a function the bash of macOS only puts it at another number, which the program then gets.
  (exec 8<&- && step "Check the image and put Xinu Host in place" "$installer" --account "$account" "$@")
else
  say "No image was given, so the app was left out"
fi

[ -z "$later" ] || say "$later"
if [ -n "$dry" ]; then
  say "Nothing was changed"
  exit 0
fi
say "Done. What was made is in $list"
say "The key of the volume has no copy, and until you turn on the backup in \"Set up\" on the phone nothing can bring the data back"
say "macOS may say that open-volume was added to the programs that start by themselves. Leave it switched on in System Settings, General, Login Items: it opens the volume"
if [ -d "$app" ]; then
  say "Now sign in as $person, open Xinu Host, and follow its Setup. Then lock the screen and do not sign out"
  say "After each restart somebody has to sign in at this Mac as $person. Until then nothing of it runs"
else
  say "The app is still missing. Run the same command again with the name of its image, Xinu-Host.dmg, at the end"
fi
