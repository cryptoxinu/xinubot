# shellcheck shell=bash disable=SC2034,SC2154
# Shared by trial.sh and reader.sh, on a Mac of GitHub's alone: a certificate that is made here, a signed app in a sandbox,
# and somebody who answers the question of macOS. Read with `source`; `out` is the folder for the result.
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo 'on a machine of GitHub only' >&2
  exit 1
fi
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

# build <name> <more entitlements> [sandbox: true|false] [version], of the program $program
build() {
  local app="$work/$1.app"
  rm -rf "$app"; mkdir -p "$app/Contents/MacOS"
  cp "$work/${program:-notes-trial}" "$app/Contents/MacOS/notes-trial"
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
EVENTS='<key>com.apple.security.automation.apple-events</key><true/>'
EXCEPTION='<key>com.apple.security.temporary-exception.apple-events</key><array><string>com.apple.Notes</string></array>'
