#!/bin/bash
# trial.sh <folder for the result> [short]: may a sandboxed, signed app ask Apple's Notes something, and what does macOS ask? On a Mac of
# GitHub's alone, which is gone afterwards, with made-up notes. It never changes what macOS remembers about permissions: it
# reads that list, lets the question come up, and answers it at its own window. Where that does not work, it says so and goes on.
set -uo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo 'on a machine of GitHub only' >&2
  exit 1
fi
out="${1:?usage: trial.sh <folder> [short]}"
short="${2:-}" # leaves out what needs no second look: the ways that fail, and the five thousand notes
here="$(cd "$(dirname "$0")" && pwd)"
work=$(mktemp -d)
SYSTEM=/Library/Keychains/System.keychain
keychain="$work/trial.keychain-db"
tidy() {
  security delete-keychain "$keychain" 2>/dev/null
  sudo security delete-certificate -c 'Notes Trial' "$SYSTEM" 2>/dev/null
  rm -rf "$work"
}
trap tidy EXIT
mkdir -p "$out"
part() { printf '\n== %s (%s s)\n' "$*" "$SECONDS"; }

part 'the machine'
sw_vers; csrutil status; uname -m; id -un; stat -f 'at the screen: %Su' /dev/console
defaults read /System/Applications/Notes.app/Contents/Info CFBundleShortVersionString
part 'what macOS already allows here (read only)'
kept="$HOME/Library/Application Support/com.apple.TCC/TCC.db"
ls -la "$(dirname "$kept")" 2>&1 | tail -n +2
sqlite3 -readonly "$kept" "select client, auth_value, indirect_object_identifier from access where service='kTCCServiceAppleEvents'" 2>&1 | sort | uniq -c

part 'a certificate that is made here'
printf '%s\n' '[req]' 'distinguished_name = name' 'x509_extensions = use' 'prompt = no' '[name]' 'CN = Notes Trial' '[use]' \
  'basicConstraints = critical, CA:false' 'keyUsage = critical, digitalSignature' 'extendedKeyUsage = critical, codeSigning' > "$work/request.cnf"
password=$(/usr/bin/openssl rand -hex 24)
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$work/request.cnf" -keyout "$work/trial.key" -out "$work/trial.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$work/trial.key" -in "$work/trial.pem" -name 'Notes Trial' -out "$work/trial.p12" -passout "pass:$password"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/trial.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" login.keychain-db
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k "$SYSTEM" "$work/trial.pem"
security find-identity -v -p codesigning "$keychain" | grep "Notes Trial" || { echo "no certificate, so nothing can be shown"; exit 1; }

# build <name> <more entitlements> [sandbox: true|false] [version]
build() {
  local app="$work/$1.app"
  rm -rf "$app"; mkdir -p "$app/Contents/MacOS"
  cp "$work/notes-trial" "$app/Contents/MacOS/notes-trial"
  cat > "$app/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.example.notes-trial.$1</string>
<key>CFBundleName</key><string>Notes Trial $1</string>
<key>CFBundleExecutable</key><string>notes-trial</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${4:-1}</string>
<key>LSUIElement</key><true/>
<key>NSAppleEventsUsageDescription</key><string>To find and make notes when you ask for it.</string>
</dict></plist>
P
  printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' '<plist version="1.0"><dict>' > "$work/$1.entitlements"
  [ "${3:-true}" = true ] && echo '<key>com.apple.security.app-sandbox</key><true/>' >> "$work/$1.entitlements"
  printf '%s\n' "$2" '</dict></plist>' >> "$work/$1.entitlements"
  codesign --force --options runtime --timestamp=none --keychain "$keychain" -s 'Notes Trial' --entitlements "$work/$1.entitlements" "$app" 2>&1
  codesign --verify --strict "$app" && echo "$1: signed, $(codesign -d -r- "$app" 2>/dev/null | tail -1)"
}
# ask <seconds> <app> <words...>: starts it as macOS starts an app, so that it answers for itself, and shows what it said.
ask() {
  local most="$1" app="$2"; shift 2
  local said="$work/said-$RANDOM"
  : > "$said"
  perl -e 'alarm shift; exec @ARGV' "$most" open -n -W --stdout "$said" --stderr "$said" "$work/$app.app" --args "$@"
  local end=$?
  sed "s/^/  [$app $1] /" "$said"
  [ $end = 0 ] || { echo "  [$app $1] no end within $most s (status $end)"; pkill -f "$work/$app.app" ; }
}
# What stands on the screen as a question, and its buttons.
question() {
  perl -e 'alarm 30; exec @ARGV' osascript 2>&1 <<'S'
tell application "System Events"
  set found to {}
  repeat with p in {"UserNotificationCenter", "universalAccessAuthWarn", "CoreServicesUIAgent"}
    if exists process p then
      repeat with w in windows of process p
        set end of found to (p as text) & ": " & ((value of static texts of w) as text) & " / buttons: " & ((name of buttons of w) as text)
      end repeat
    end if
  end repeat
  return found as text
end tell
S
}
# press <the name of the button>: answers the question at its window, as a person would.
press() {
  perl -e 'alarm 30; exec @ARGV' osascript 2>&1 - "$1" <<'S'
on run {wanted}
  tell application "System Events" to tell process "UserNotificationCenter"
    click (first button of window 1 whose name starts with wanted)
  end tell
  return "pressed " & wanted
end run
S
}
# answered <button> <seconds> <app> <words...>: the same as ask, with somebody who answers the question.
answered() {
  local button="$1"; shift
  ask "$@" &
  local job=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    sleep 3
    kill -0 $job 2>/dev/null || break
    local text; text=$(question)
    if [[ "$text" == *buttons:* ]]; then
      echo "  macOS asks: $text"
      screencapture -x "$out/question-$button.png" 2>&1
      press "$button"
      break
    fi
  done
  wait $job
}

part 'the app, in five ways'
xcrun swiftc -O -swift-version 5 "$here/main.swift" -o "$work/notes-trial" || exit 1
EVENTS='<key>com.apple.security.automation.apple-events</key><true/>'
EXCEPTION='<key>com.apple.security.temporary-exception.apple-events</key><array><string>com.apple.Notes</string></array>'
TARGETS='<key>com.apple.security.scripting-targets</key><dict><key>com.apple.Notes</key><array><string>com.apple.Notes.openlocation</string></array></dict>'
build bare ''
build automation "$EVENTS"
build targets "$EVENTS$TARGETS"
build exceptiononly "$EXCEPTION"
build both "$EVENTS$EXCEPTION"
build refused "$EVENTS$EXCEPTION"
echo "access groups that Notes offers:"; sdef /System/Applications/Notes.app | grep access-group

part 'with Notes not running'
pkill -x Notes; ask 30 both permission
part 'Notes is started'
open -g -a Notes; sleep 15; pgrep -lx Notes; screencapture -x "$out/notes-first.png" 2>&1
question
# The welcome of a first start stands before everything else.
osascript -e 'tell application "System Events" to tell process "Notes" to click (first button of sheet 1 of window 1 whose name is "Continue")' 2>&1
osascript -e 'tell application "System Events" to tell process "Notes" to click (first button of window 1 whose name is "Continue")' 2>&1
sleep 2; screencapture -x "$out/notes-second.png" 2>&1
part 'way: targets, allowed at the question'
build targetsyes "$EVENTS$TARGETS"
answered 'Allow' 60 targetsyes count
ask 30 targetsyes permission
ask 60 targetsyes look
if [ -z "$short" ]; then
for one in bare automation targets exceptiononly; do
  part "way: $one"
  ask 30 "$one" permission
  answered 'Don' 45 "$one" count
done
part 'way: refused at the question, then asked again'
answered 'Don' 60 refused count
ask 30 refused count
ask 30 refused permission
fi
part 'way: both, allowed at the question'
answered 'Allow' 60 both count
answered 'OK' 45 both count
ask 30 both permission
part 'folders and notes'
ask 120 both look
ask 120 both make 'Trial note'
ask 120 both look
ask 120 both ids
ask 180 both exact
ask 180 both places
part 'a new version of the app with the same signer: is it asked again?'
build both "$EVENTS$EXCEPTION" true 2
ask 45 both permission; answered 'Allow' 45 both count
ask 60 both make 'Lock me'
ask 60 both show 'Lock me'
bash "$here/lock.sh" "$out" 2>&1 | sed 's/^/  [lock] /'
part 'a locked note, if there is one'
ask 120 both read 'Lock me'
part 'after Notes was ended and started again'
screencapture -x "$out/lock-before-end.png" 2>&1
id=$(cat "$work"/said-* | sed -n 's/^a new note: [0-9]* ms: \(x-coredata[^ ]*\) .*/\1/p' | head -1)
pkill -x Notes; sleep 5; open -g -a Notes; sleep 8
ask 120 both still "$id"
echo 'the locked note, closed:'; ask 120 both read 'Lock me'
ask 60 both show 'Lock me'; sleep 2; screencapture -x "$out/lock-closed.png" 2>&1
ask 60 both look
if [ -z "$short" ]; then
part 'five thousand notes'
ask 1500 both seed 5000
ask 900 both time
part 'the same after a new start of Notes'
pkill -x Notes; sleep 3; open -g -a Notes; sleep 8
ask 900 both time
fi
part 'what macOS kept, and what the sandbox refused'
sqlite3 -readonly "$kept" "select client, auth_value, indirect_object_identifier from access where service='kTCCServiceAppleEvents' and client like 'dev.example.%'" 2>&1
log show --last 45m --style compact --predicate 'sender == "Sandbox" and eventMessage contains "notes-trial"' 2>/dev/null | grep -o 'deny.*' | sort | uniq -c | sort -rn | head -20
part 'end'
