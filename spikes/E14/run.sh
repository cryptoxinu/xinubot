#!/bin/bash
# Spike E14, one name for each question of the brief: run.sh all | <name> ...
# Only for a Mac that is thrown away or a test account: it makes a volume, an account and a job of root, and removes them.
# The account that runs it is a standard one; `sudo` stands for the administrator who is there at the set-up.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=$(mktemp -d) && W=$(cd "$W" && pwd -P)
NAME=xb-e14 PLACE=/opt/$NAME SOCKET=/var/run/$NAME.sock JOB=/Library/LaunchDaemons/local.$NAME.plist
bad=0
ok() { printf '  yes  %s\n' "$*"; }
no() { printf '  NO   %s\n' "$*"; bad=1; }
is() { local what=$1 want=$2; if [ "$3" = "$want" ]; then ok "$what"; else no "$what: \"$3\", not \"$want\""; fi; }
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }
container=$(diskutil info -plist /System/Volumes/Data | plutil -extract APFSContainerReference raw -)
field() { diskutil info -plist "${2:-$V}" 2>/dev/null | plutil -extract "$1" raw - 2>/dev/null; }
make_volume() { # <file with the secret>: root makes it, and says the identity
  sudo diskutil apfs addVolume "$container" APFS "$NAME" -stdinpassphrase -nomount < "$1" |
    sed -nE 's/.*Created new APFS Volume (disk[0-9s]+).*/\1/p' | head -1
}
ask() { # what the account says to the job of root
  limit 60 node -e 'const s = require("node:net").connect(process.argv[1]); process.stdin.pipe(s); s.pipe(process.stdout); s.on("error", (e) => { console.log(e.code); process.exit(1) })' "$SOCKET"
}
open_it() { { printf 'open '; cat "${1:-$W/key}"; echo; } | ask; }
close_it() { echo close | ask; }
opened() { case $(open_it) in good*) return 0 ;; *) return 1 ;; esac; }
settings() { printf 'VOLUME=%q\nPLACE=%q\n' "$1" "$PLACE" | sudo tee /etc/$NAME.conf > /dev/null; }

clean() {
  sudo launchctl bootout "system/local.$NAME" 2> /dev/null
  local n
  for n in $(diskutil apfs list -plist "$container" | plutil -convert json -o - - |
    jq -r --arg n "$NAME" '.Containers[0].Volumes[]|select(.Name==$n)|.DeviceIdentifier'); do
    sudo diskutil quiet apfs deleteVolume "$n"
  done
  sudo rm -f "$JOB" "/etc/$NAME.conf" "$SOCKET" /usr/local/bin/$NAME
  sudo rmdir "$PLACE" 2> /dev/null
  id e14other > /dev/null 2>&1 && sudo sysadminctl -deleteUser e14other > /dev/null 2>&1
  rm -rf "$W"
}
trap clean EXIT

create() {
  openssl rand -hex 32 | tr -d '\n' > "$W/key" && openssl rand -hex 32 | tr -d '\n' > "$W/other"
  local d
  limit 15 diskutil apfs addVolume "$container" APFS "$NAME" -stdinpassphrase -nomount < "$W/key" > /dev/null 2>&1
  is "a standard account alone cannot make it (142: macOS waits for an administrator)" 142 $?
  d=$(make_volume "$W/key")
  V=$(field VolumeUUID "$d")
  [ -n "$V" ] && ok "an administrator makes it, with a secret from a pipe" || { no "no volume"; return; }
  is "it is encrypted" true "$(field Encryption)"
  is "it is locked at first" true "$(field Locked)"
  limit 15 diskutil apfs unlockVolume "$V" -stdinpassphrase -nomount < "$W/key" > /dev/null 2>&1
  is "a standard account alone cannot unlock it, with the right secret (142)" 142 $?
  sudo mkdir -p "$PLACE" /usr/local/bin && sudo install -m 755 -o root "$here/opener.sh" /usr/local/bin/$NAME
  settings "$V"
  sudo tee "$JOB" > /dev/null << P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.$NAME</string>
<key>ProgramArguments</key><array><string>/usr/local/bin/$NAME</string></array>
<key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>
<key>Sockets</key><dict><key>Listeners</key><dict><key>SockPathName</key><string>$SOCKET</string>
<key>SockPathOwner</key><integer>$(id -u)</integer><key>SockPathMode</key><integer>384</integer></dict></dict>
</dict></plist>
P
  sudo launchctl bootstrap system "$JOB" && ok "root's job waits at a socket of this account" || no "the job did not start"
  is "the socket is for this account alone" "$(id -u) srw-------" "$(stat -f '%u %Sp' "$SOCKET")"
  opened && ok "opened through the job" || { no "it did not open"; return; }
  sudo chown "$(id -u):$(id -g)" "$PLACE" && sudo chmod 700 "$PLACE"
  is "ownership counts on it" true "$(field GlobalPermissionsEnabled)"
  touch "$PLACE/.metadata_never_index"
  sudo tmutil addexclusion -v "$PLACE" > /dev/null 2>&1 || no "the exclusion from the backup was refused"
  echo canary-e14 > "$PLACE/canary" && ok "this account writes on it"
  echo "  empty it takes $(field CapacityInUse) bytes"
  is "closed again" closed "$(close_it)"
}

unlock() {
  is "a wrong secret opens nothing" locked "$(open_it "$W/other")"
  local from; from=$(perl -MTime::HiRes=time -e 'print time')
  opened && ok "open, without an administrator" || no "it did not open"
  perl -MTime::HiRes=time -e 'printf "  after %.1f seconds\n", time - shift' "$from"
  is "what was written is there" canary-e14 "$(cat "$PLACE/canary")"
}

args() {
  close_it > /dev/null
  bash "$here/watch-args.sh" "$W/hits" "$W/end" < "$W/key" > "$W/looked" &
  local watch=$! n
  # shellcheck disable=SC2024 # the file may be this account's
  sudo bash "$here/watch-args.sh" "$W/root-hits" "$W/end" < "$W/key" > "$W/root-looked" &
  local root=$!
  for n in 1 2 3 4 5; do opened || no "opening $n"; close_it > /dev/null; done
  touch "$W/end"
  wait $watch && ok "seen by this account: $(cat "$W/looked")" || no "a hit: $(cut -c1-120 "$W/hits" | head -3)"
  wait $root && ok "seen by root: $(cat "$W/root-looked")" || no "a hit for root: $(sudo cut -c1-120 "$W/root-hits" | head -3)"
  sudo rm -f "$W/root-hits"
  # Another secret goes into the log on purpose: only a search that finds that one says something about ours.
  local plant; plant=$(openssl rand -hex 32)
  logger "$NAME $plant"
  sleep 3
  # shellcheck disable=SC2024 # the file is this account's
  sudo log show --last 3m --info --debug > "$W/log" 2> /dev/null
  [ "$(grep -cF "$plant" "$W/log")" -gt 0 ] && ok "a secret planted in the log is found" || no "the search of the log finds nothing"
  is "the log of the Mac does not have ours" 0 "$(grep -cF "$(cat "$W/key")" "$W/log")"
  rm -f "$W/log"
  opened || no "it did not open"
}

other_account() {
  sudo sysadminctl -addUser e14other -password "$(openssl rand -hex 12)" > /dev/null 2>&1
  sudo -u e14other ls "$PLACE" > /dev/null 2>&1 && no "another account lists it" || ok "another account does not list it"
  sudo -u e14other cat "$PLACE/canary" > /dev/null 2>&1 && no "another account reads it" || ok "nor reads it"
  sudo -u e14other nc -U "$SOCKET" < /dev/null > /dev/null 2>&1 && no "it reaches the socket" || ok "nor reaches the socket"
}

index() { sudo find "$1/.Spotlight-V100" -type f 2> /dev/null | wc -l | tr -d ' '; }
exclusions() {
  # The set-up keeps Spotlight away with a file on the volume. That counts only if a volume without it gets an index.
  local control at n
  control=$(make_volume "$W/other")
  sudo diskutil quiet apfs unlockVolume "$control" -stdinpassphrase < "$W/other"
  at=$(field MountPoint "$control")
  sudo sh -c "echo canary-e14 > '$at/a.txt'" && echo canary-e14 > "$PLACE/a.txt"
  is "the same file lies on ours" "$(field DeviceIdentifier)" "$(df "$PLACE/a.txt" | awk 'END { sub("/dev/", "", $1); print $1 }')"
  for n in $(seq 1 45); do [ "$(index "$at")" = 0 ] || break; sleep 2; done
  sleep 10
  if [ "$(index "$at")" -gt 0 ]; then ok "a volume without the file gets an index: $(index "$at") files"; else no "no index there either, so nothing is shown"; fi
  is "ours has none" 0 "$(index "$PLACE")"
  echo "  mdutil on the other: $(sudo mdutil -s "$at" 2>&1 | tail -1 | tr -d '\t'); on ours: $(sudo mdutil -s "$PLACE" 2>&1 | tail -1 | tr -d '\t')"
  sudo diskutil quiet apfs deleteVolume "$control"
  sudo tmutil isexcluded "$PLACE" | grep -q '^\[Excluded\]' && ok "out of Time Machine" || no "Time Machine backs it up"
  close_it > /dev/null; opened
  sudo tmutil isexcluded "$PLACE" | grep -q '^\[Excluded\]' && ok "still so after closing and opening" || no "not after closing and opening"
  sharing -l 2> /dev/null | grep -q "$PLACE" && no "it is shared" || ok "not shared"
}

refuses() { # <name> <what the job says>: no writer starts, and nothing new lies at the place
  is "$1: the job says" "$2" "$3"
  is "$1: the writer does not start" refused: "$(echo "$3" | node "$here/writer.ts" write "$PLACE" 2 | head -1 | cut -d' ' -f1)"
  is "$1: nothing on the start disk" 0 "$(sudo ls -A "$PLACE" | wc -l | tr -d ' ')"
}

missing() {
  close_it > /dev/null
  refuses "locked" locked "$(open_it "$W/other")"
  settings 00000000-0000-4000-8000-000000000000
  refuses "missing" missing "$(open_it)"
  settings "$V"; opened || no "it did not open afterwards"
}

impostor() {
  close_it > /dev/null
  local d mine; d=$(make_volume "$W/other")
  mine=$(field DeviceIdentifier)
  is "the other one has the same name" "$NAME" "$(field VolumeName "$d")"
  is "its secret does not open ours" locked "$(open_it "$W/other")"
  opened && ok "the identity finds ours" || no "ours did not open"
  is "ours is the one that is mounted" "/dev/$mine" "$(df "$PLACE" | awk 'END { print $1 }')"
  is "the other one stays locked" true "$(field Locked "$d")"
  sudo diskutil quiet apfs deleteVolume "$d"
}

away() { # <name> <what the writer must say at the end> <command>: rows are counted by what the writer was told
  local what=$1 end=$2 told; shift 2
  mkdir -p "$PLACE/w"
  { echo "good $(stat -f %d "$PLACE/w")"; sleep 10; } | node "$here/writer.ts" write "$PLACE/w" 2 > "$W/said" 2>&1 &
  local writer=$!
  sleep 4
  "$@" > /dev/null 2>&1
  wait $writer
  told=$(grep '^told' "$W/said" | tail -1 | cut -d' ' -f2)
  is "$what: the writer ends with" "$end" "$(grep -v '^told' "$W/said" | head -1 | cut -d' ' -f1-3)"
  [ "$what" = deleted ] && { is "deleted: nothing on the start disk" 0 "$(sudo ls -A "$PLACE" | wc -l | tr -d ' ')"; return; }
  opened || no "$what: it did not open again"
  is "$what: the last row it was told is there" "last $told ok" "$(node "$here/writer.ts" last "$PLACE/w")"
}

unmount() {
  away "eject" closed sudo diskutil unmount "$V"
  away "closing while it writes" closed close_it
  away "forced" "failed ERR_SQLITE_ERROR 778" sudo diskutil unmount force "$V"
}

stop() {
  { echo "good $(stat -f %d "$PLACE")"; sleep 3; } | node "$here/writer.ts" write "$PLACE" 5 | tail -1 | grep -q '^closed' &&
    ok "the writer closes its store" || no "the writer did not close"
  is "the job closes the volume" closed "$(close_it)"
  is "it is locked" true "$(field Locked)"
  opened || no "it did not open afterwards"
}

sqlite_speed() {
  mkdir -p "$W/disk" "$PLACE/speed-of"
  local n f
  for n in 1 2 3; do for f in plain full; do
    printf '  start disk, %s: ' $f; node "$here/writer.ts" speed "$W/disk" $f
    printf '  volume, %s:     ' $f; node "$here/writer.ts" speed "$PLACE/speed-of" $f
  done; done
}

deleted() { away "deleted" "failed ERR_SQLITE_ERROR 778" sudo diskutil apfs deleteVolume "$V"; }

names=(create unlock args other_account exclusions missing impostor unmount stop sqlite_speed deleted)
dsmemberutil checkmembership -U "$(id -un)" -G admin | grep -q 'is a member' && { echo "run it from a standard account"; exit 64; }
[ "${1:-}" = all ] || names=(create "$@")
V=''
for name in "${names[@]}"; do
  echo "$name"
  # Each of them starts with an open volume, also when it is run alone.
  case $name in create | unlock) ;; *) opened || no "the volume is not open" ;; esac
  "$name"
done
exit $bad
