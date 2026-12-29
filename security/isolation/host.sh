#!/bin/bash
# The host part of the isolation suite (L71): what only a real Mac with two accounts can show. Nothing runs it by itself, and
# no run of the tests counts it as passed: `daemon/test/isolation/support/waiting.ts` names each of its cases as not run.
#
#   security/isolation/host.sh steps
#   sudo security/isolation/host.sh <part> --hosted <number> --beside <account> [--dry-run]
#
# Both installations are made for this test and hold invented data: the hosted one by `xinu-install add`, the one beside it by
# hand in a second test account. The operator's own is never read, stopped, filled or measured. Each part works only on
# accounts that `begin` has marked, after somebody typed their names, and it refuses the account of whoever runs it.
#
# parts: begin places lock fill unfill load registry listen cold traces end
# Each prints one line for each figure, `RESULT <test> <what> <count>`, and no account, address or path in it.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

HOST_ROOT=${XINU_HOST_ROOT:-/Library/Application Support/XinuHost}
VOLUMES=${XINU_HOST_VOLUMES:-/Library/Application Support/XinuHome}
MARKER=isolation-test
FILLER=isolation-filler
LOAD_SECONDS=600

fail() {
  echo "host.sh: $1" >&2
  exit 1
}
result() { echo "RESULT $1 $2 $3"; }
steps() {
  cat <<'TEXT'
NOT RUN. The steps of the host part, in this order. Each needs a person at the host and, where it says so, a second device.
 1. Make a standard test account and an installation in it, from a signed test build with a port and a link of its own.
 2. xinu-install add --name Test, join it with a test phone, talk to it with invented words.
 3. begin            type both names; from here on the parts below work, and on nothing else.
 4. places, lock     ST-160: files, sockets and locks of each, opened as the other one.
 5. fill             ST-163: then 100 turns and one backup in the one beside it; then unfill.
 6. load             ST-164: ten minutes, with the trace of the one beside it at the same time.
 7. registry         ST-168: the record is taken away, doubled and changed, and put back; then the same over a restart.
 8. listen           ST-169: then try the link key and each address it shows from a phone in another network.
 9. cold             ST-176: after each of four restarts: nobody signed in, one, both with the screen locked, a day away.
10. traces           ST-178: after a shell command, the browser, a vendor runtime and a crash in each.
11. end              takes the marks and the filler away. Then xinu-install remove --discard, and the test account by hand.
TEXT
}

part=${1:-steps}
[ $# -eq 0 ] || shift
hosted='' beside='' dry=0
while [ $# -gt 0 ]; do
  case $1 in
    --hosted | --beside)
      [ $# -ge 2 ] || fail "$1 needs a word after it"
      if [ "$1" = --hosted ]; then hosted=$2; else beside=$2; fi
      shift 2
      ;;
    --dry-run)
      dry=1
      shift
      ;;
    *) fail "unknown: $1" ;;
  esac
done
if [ "$part" = steps ]; then
  steps
  exit 0
fi
case $part in
  begin | places | lock | fill | unfill | load | registry | listen | cold | traces | end) ;;
  *) fail "unknown part: $part" ;;
esac
[[ $hosted =~ ^[1-9][0-9]*$ ]] || fail 'say --hosted <number>, as xinu-install list shows it'
[[ $beside =~ ^[a-z_][a-z0-9_-]*$ ]] || fail 'say --beside <account>'

# -- Whose they are. All of it is judged before anything is touched.

registry_dir="$HOST_ROOT/registry"
record="$registry_dir/$hosted.json"
second_record="$registry_dir/$((hosted + 900)).json"
[ -f "$record" ] || fail "there is no installation $hosted"
guest=$(sed -n 's/.*"account" *: *"\([A-Za-z0-9_.-]*\)".*/\1/p' "$record" | head -1)
[ "$guest" = "xinuhosted$hosted" ] || fail "the record of $hosted names another account than add gives"
console=$(stat -f %Su /dev/console 2>/dev/null || true)
for own in "${SUDO_USER:-}" "$(id -un)" "$console" root; do
  if [ "$beside" = "$own" ]; then fail 'the one beside it is your own account. This works on test accounts only'; fi
done
[ "$beside" != "$guest" ] || fail 'the two are one'
guest_data="$VOLUMES/$guest/data"
beside_data="$VOLUMES/$beside/data"
[ -d "$guest_data" ] || fail 'the volume of the hosted one is not open'
[ -d "$beside_data" ] || fail 'the one beside it has no volume of its own'

if [ "$part" = begin ]; then
  echo "This marks two installations as made for this test: $guest and $beside. What they hold may be lost."
  for name in "$guest" "$beside"; do
    printf 'Type %s: ' "$name"
    read -r said || said=''
    [ "$said" = "$name" ] || fail 'that is another name. Nothing was changed'
  done
  if [ $dry = 1 ]; then
    echo 'would mark both'
    exit 0
  fi
  for data in "$guest_data" "$beside_data"; do : >"$data/$MARKER"; done
  echo 'marked'
  exit 0
fi
for data in "$guest_data" "$beside_data"; do
  [ -f "$data/$MARKER" ] || fail 'begin has not marked both as made for this test'
done
if [ $dry = 1 ]; then
  echo "would run $part on $guest beside $beside"
  exit 0
fi
[ "$(id -u)" = 0 ] || fail 'run it with sudo'

as() {
  local who=$1
  shift
  sudo -n -u "$who" "$@"
}
all_of() { find "$VOLUMES/$1/data" "/Users/$1/Library" "$(as "$1" getconf DARWIN_USER_TEMP_DIR)" -print0 2>/dev/null || true; }
# How many of the paths that come in an account can read or change.
opened() {
  local who=$1 count=0 path
  while IFS= read -r -d '' path; do
    if as "$who" /bin/test -r "$path" 2>/dev/null || as "$who" /bin/test -w "$path" 2>/dev/null; then count=$((count + 1)); fi
  done
  echo $count
}
lines() { wc -l | tr -d ' '; }
level() { sed -n 's/.*"level" *: *"\([a-z]*\)".*/\1/p' "$HOST_ROOT/drop/$hosted/level.json" 2>/dev/null || true; }
running() { { pgrep -u "$1" -f 'Xinu Host|xinud' 2>/dev/null || true; } | lines; }
free_mb() { df -m "$1" | awk 'NR == 2 { print $4 }'; }

places() {
  result ST-160 of-the-hosted-one-opened-by-the-other "$(all_of "$guest" | opened "$beside")"
  result ST-160 of-the-other-opened-by-the-hosted-one "$(all_of "$beside" | opened "$guest")"
  # Without this line nobody knows whether anything was tried.
  result ST-160 places-tried "$({ all_of "$guest" && all_of "$beside"; } | tr -cd '\0' | wc -c | tr -d ' ')"
}
lock() {
  local file="$HOST_ROOT/heavy.lock" who count=0
  result ST-160 bytes-in-the-lock "$(stat -f %z "$file")"
  for who in "$guest" "$beside"; do
    if as "$who" /bin/test -w "$file" 2>/dev/null; then count=$((count + 1)); fi
  done
  result ST-160 accounts-that-can-write-the-lock $count
}
fill() {
  # Its own volume has a limit, so the disk of the host keeps what it has.
  as "$guest" /bin/dd if=/dev/zero of="$guest_data/$FILLER" bs=1m 2>/dev/null || true
  result ST-163 free-mb-of-the-hosted-one "$(free_mb "$guest_data")"
  result ST-163 programs-of-the-other-one "$(running "$beside")"
}
unfill() {
  rm -f "${guest_data:?}/${FILLER:?}"
  result ST-163 free-mb-of-the-hosted-one "$(free_mb "$guest_data")"
}
load() {
  local end second=0 busy=0 stopped=-1
  # Both end by themselves, also when this script does not.
  as "$guest" /usr/bin/perl -e 'alarm 600; my @m; for (1 .. 64) { push @m, "x" x (256 << 20); sleep 1 } sleep 600' &
  as "$guest" /usr/bin/perl -e 'alarm 600; 1 while 1' &
  end=$((SECONDS + LOAD_SECONDS))
  while [ $SECONDS -lt $end ]; do
    if [ "$(level)" != green ]; then busy=$((busy + 1)); fi
    if [ $stopped -lt 0 ] && [ "$(running "$guest")" = 0 ]; then stopped=$second; fi
    if [ "$(running "$beside")" = 0 ]; then result ST-164 the-other-one-was-down-at-second $second; fi
    second=$((second + 1))
    sleep 1
  done
  result ST-164 seconds-not-green $busy
  result ST-164 second-at-which-the-hosted-one-was-stopped $stopped
}
registry() {
  local kept="$HOST_ROOT/isolation-record.json"
  [ ! -e "$kept" ] || fail 'a record is still put aside from a run that was cut. Put it back by hand first'
  cp -p "$record" "$kept"
  back() {
    cp -p "$kept" "$record"
    rm -f "${second_record:?}"
  }
  trap 'back; rm -f "${HOST_ROOT:?}/isolation-record.json"' EXIT
  tried() {
    pkill -u "$guest" -f 'Xinu Host' 2>/dev/null || true
    sleep 30
    result ST-168 "daemons-with-a-record-that-is-$1" "$({ pgrep -u "$guest" -f xinud 2>/dev/null || true; } | lines)"
    back
  }
  sed 's/"volumeUUID" *: *"[^"]*"/"volumeUUID":"00000000-0000-0000-0000-000000000000"/' "$kept" >"$record"
  tried changed
  cp -p "$kept" "$second_record"
  tried doubled
  mv "$record" "$second_record"
  tried moved
  result ST-168 programs-of-the-other-one "$(running "$beside")"
}
listen() {
  # Of the two test accounts only. Which other programs of this Mac listen is nobody's business here.
  result ST-169 programs-that-listen-beyond-this-mac "$({ lsof -nP -a -u "$guest,$beside" -iTCP -sTCP:LISTEN 2>/dev/null || true; } |
    awk 'NR > 1 && $9 !~ /^(127\.0\.0\.1|\[::1\]):/' | lines)"
}
cold() {
  local who
  for who in "$guest" "$beside"; do
    if launchctl print "gui/$(id -u "$who")" >/dev/null 2>&1; then
      result ST-176 programs-of-one-that-is-signed-in "$(running "$who")"
    else
      result ST-176 programs-of-one-that-is-not-signed-in "$(running "$who")"
    fi
  done
}
traces() {
  local mark
  printf 'The mark that was typed into the hosted one: '
  read -r mark
  [[ $mark =~ ^[a-z0-9]{12,}$ ]] || fail 'a mark is 12 small letters and digits or more, else it is found anywhere'
  # The mark reaches grep by a file that is not there, so that no command of this search holds it.
  result ST-178 in-arguments-and-environment "$(ps -axww -E -o command= | { grep -cF -f <(echo "$mark") || true; })"
  result ST-178 in-crash-reports "$({ grep -rlF -f <(echo "$mark") /Library/Logs/DiagnosticReports "/Users/$guest/Library/Logs/DiagnosticReports" 2>/dev/null || true; } | lines)"
  result ST-178 in-the-system-log "$({ log show --last 1h --style compact 2>/dev/null || true; } | { grep -cF -f <(echo "$mark") || true; })"
  result ST-178 in-the-search-index "$({ as "$beside" mdfind "$mark" 2>/dev/null || true; } | lines)"
  if tmutil isexcluded "$guest_data" 2>/dev/null | grep -q Excluded; then
    result ST-178 in-the-backup-of-the-system 0
  else
    result ST-178 in-the-backup-of-the-system 1
  fi
}
end() {
  rm -f "${guest_data:?}/${FILLER:?}" "${guest_data:?}/${MARKER:?}" "${beside_data:?}/${MARKER:?}"
  echo 'the marks are gone. Next: xinu-install remove --discard, then the second test account by hand'
}
"$part"
