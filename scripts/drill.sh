#!/bin/bash
# The drills of docs/operations/drills.md, step by step. Nothing here is done until a person has done it at the Mac.
#
#   scripts/drill.sh list
#   scripts/drill.sh <1 to 4> --version <version> --commit <commit> --out <folder>
#   scripts/drill.sh quiet                 does anything of Xinu Host still run in this account?
#   scripts/drill.sh rehearse <1 to 4>     the tests that play this drill with invented data, from a checkout. Proves no drill
#
# It says what to do and asks what you saw. It never stops, starts, deletes, restores or sends anything itself. The record in
# <folder> says "NOT PROVEN" from its first line on. Only when every step was answered with "passed" does it say "PASSED":
# a drill that was left halfway stays not proven. Drill 5 has a sheet of its own: scripts/owner-setup.sh <commit> finish.
set -euo pipefail
umask 077
export LC_ALL=C

fail() {
  echo "drill.sh: $1" >&2
  exit 2
}

title() {
  case $1 in
    1) echo 'Restore' ;;
    2) echo 'Stopping it' ;;
    3) echo 'Loss' ;;
    4) echo 'Update and way back' ;;
    *) fail 'there are drills 1 to 4 here. Drill 5 is handed in with scripts/owner-setup.sh' ;;
  esac
}

# One step a line: what to do | when it has passed.
steps() {
  case $1 in
    1) cat <<'TEXT' ;;
On a Xinu Bot with invented data do steps 1 to 5 of restore-drill.md, the full one|The disk shows "Your backup is up to date", and Xinu Bot is stopped
On a clean account choose "Restore from a Backup" and type the key from the paper|The restore began with the key from the paper
End Xinu Host by force while it works, and open it again|It went on by itself
Read the report|No line about a missing list of deletions, and none about damaged files
Look for the message you deleted and the fact you forgot, in the search too|Neither is there
Try to connect with the device you removed|It cannot connect
Look at the open question, the automations and the standing permissions|The question is expired, everything else waits for your signature, and nothing ran or was sent
Pair the phone, then the Mac app|What was typed and not sent is still there, and none of it was sent
Leave the disk connected|A first backup was made without being asked
TEXT
    2) cat <<'TEXT' ;;
Start a message to yourself, a long command, a web page that a bot reads and a job in a container|All of them are running
Pause from the phone, resume, start the work again, pause from the Mac app, then from the menu of Xinu Host|Each time nothing new began after 2 seconds, and the commands and Chrome were gone
Restart the Mac|It is still paused, and "Resume" asks for your face, finger or password
In a test build whose daemon hangs: run xinu-stop from another computer, then "drill.sh quiet" in the same account|xinu-stop says "Stopped", and quiet says that nothing runs
Restart the Mac and run "drill.sh quiet" once more|Nothing came back, and what may have taken effect is listed
Choose Isolate in the menu of Xinu Host|Neither the phone nor the Mac app reaches it
In a test build with a movable clock: go past 72 hours without touching a device, four times|Nothing went out unattended, and it worked again after a message, an answer, a card that was seen and a decision
In a test build whose daemon fails at its start: start it|It stays down after the fifth start within ten minutes, and says so
TEXT
    3) cat <<'TEXT' ;;
Print the page for loss now, and put the Mac that runs Xinu Bot out of reach|You have only the paper and another device
Hold the paper against what you have|Every account, device, second Mac, key, vendor sign-in and web session is on it, and no password or key
Go through the lists for a lost host, phone, Mac app and provider key, and stop before each last click|You came to every place without the Mac and without asking anybody
Do the export for real with invented data, and open it|It opens and is whole
Go through "Retire Xinu Bot for good" and read "What Xinu Bot cannot delete" to the end|Nothing was missing
Put the page away|It is not where the Mac is, and not where the recovery key is
TEXT
    4) cat <<'TEXT' ;;
Offer each of the builds that step 1 of drill 4 names|Each was refused before anything was replaced, and you were told
Update for real|macOS allows what it allowed before, and it is paused only if it was
Update once more and cut the power midway|One working app is there, and it did not go back by itself
Remove one device, delete one message for good, and go back to the build before|It starts paused, the device cannot connect, the message is not there
Use your phone after going back|It works without pairing, nothing was sent twice, and Xinu Host says which newer data was put aside
Update the Mac app and take it back|What you had typed and not sent is still there
TEXT
  esac
}

# The tests that play a drill. They use made-up data in folders that they take away again.
plays() {
  case $1 in
    1) echo daemon/test/restore/{daemon,crash,kept-files,refusals}.test.ts daemon/test/backup/{seal,damage}.test.ts ;;
    2) echo daemon/test/engine/{stop,stop-edges,held-pause,pause-holders}.test.ts daemon/test/scheduler/silence.test.ts ;;
    3) echo daemon/test/export/{whole,opener}.test.ts ;;
    4) echo daemon/test/update/{signed-only,back-signed,power,power-back,after-back}.test.ts daemon/test/restore/rollback.test.ts ;;
  esac
}

# Counts, and names no program: the list of them is nobody else's business.
quiet() {
  local all count
  [ "$(uname)" = Darwin ] || fail 'only on a Mac does the list of programs say where each one lies'
  all=$(ps -axo uid=,comm=) || fail 'the list of programs could not be read, so nothing is known'
  count=$(awk -v me="$(id -u)" '$1 == me && index($0, "/Xinu Host.app/") && !/\/xinu-stop$/ { n++ } END { print n + 0 }' <<<"$all")
  if [ "$count" -eq 0 ]; then
    echo 'Nothing of Xinu Host runs in this account.'
  else
    echo "$count program(s) of Xinu Host still run in this account."
    return 1
  fi
}

guide() {
  local number=$1 version=$2 commit=$3 folder=$4 name record day at=0 open=0 todo passes answer
  name=$(title "$number")
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'the version stands in release.json, such as 1.4.0'
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail 'the commit stands in release.json and has 40 signs'
  [ -d "$folder" ] || fail 'the folder for the record is not there'
  day=$(date +%Y-%m-%d)
  record="$folder/drill-$number-$version-$(date +%Y%m%d-%H%M%S).txt"
  (set -o noclobber && : >"$record") 2>/dev/null || fail 'the record could not be begun'
  printf 'NOT PROVEN  drill %s, %s: begun and not finished\n%s, version %s, commit %s\n' \
    "$number" "$name" "$day" "$version" "$commit" >"$record"
  echo "Drill $number, $name. Type passed only for what you saw yourself. Anything else counts as not passed."
  while IFS='|' read -r todo passes <&3; do
    at=$((at + 1))
    printf '\n%s. %s.\n   Passed when: %s.\n   > ' "$at" "$todo" "$passes"
    IFS= read -r answer || {
      echo
      echo "Left at step $at. The drill is NOT PROVEN."
      return 1
    }
    if [ "$answer" = passed ]; then
      echo "passed      $at. $passes" >>"$record"
    else
      open=$((open + 1))
      echo "NOT PASSED  $at. $passes" >>"$record"
    fi
  done 3< <(steps "$number")
  [ "$at" -gt 0 ] || fail 'this drill has no steps'
  echo
  if [ "$open" -gt 0 ]; then
    sed "1s/.*/NOT PASSED  drill $number, $name: $open of $at steps are open/" "$record" >"$record.new"
    mv "$record.new" "$record"
    echo "$open of $at steps are open. The release waits, and the whole drill is done again on the build that repairs it."
    return 1
  fi
  sed "1s/.*/PASSED      drill $number, $name: $at of $at steps/" "$record" >"$record.new"
  mv "$record.new" "$record"
  echo "For the notes of the build: $day, version $version, drill $number passed, nothing open."
}

case ${1:-} in
  list)
    [ $# -eq 1 ] || fail 'list takes nothing more'
    for n in 1 2 3 4; do echo "$n  $(title "$n"), $(steps "$n" | wc -l | tr -d ' ') steps"; done
    echo '5  Hands off our own apps: scripts/owner-setup.sh <commit> finish <owner/name> <tag>'
    ;;
  quiet)
    [ $# -eq 1 ] || fail 'quiet takes nothing more'
    quiet
    ;;
  rehearse)
    [ $# -eq 2 ] || fail 'rehearse takes the number of a drill'
    name=$(title "$2")
    cd "$(dirname "$0")/.."
    read -ra files <<<"$(plays "$2")"
    for file in "${files[@]}"; do [ -f "$file" ] || fail "$file is gone"; done
    node --test "${files[@]}"
    echo "Rehearsed: drill $2, $name. This proves no drill: a person has to do it at the Mac."
    ;;
  [0-9]*)
    number=$1 version='' commit='' out=''
    title "$number" >/dev/null
    shift
    while [ $# -gt 0 ]; do
      [ $# -ge 2 ] || fail "$1 needs a word after it"
      case $1 in
        --version) version=$2 ;;
        --commit) commit=$2 ;;
        --out) out=$2 ;;
        *) fail "unknown: $1" ;;
      esac
      shift 2
    done
    guide "$number" "$version" "$commit" "$out"
    ;;
  *) fail 'usage: drill.sh list | <1 to 4> --version … --commit … --out <folder> | quiet | rehearse <1 to 4>' ;;
esac
