#!/bin/bash
# prepare.sh <Apple team> <name of the iPhone> <folder>: for a builder, before the sitting, with the iPhone at the cable. Builds both
# apps signed, puts one on the iPhone, and writes into the folder the one file that the owner opens.
# prepare.sh rehearse <number of a simulator> <folder>: the same with a simulator in the iPhone's place, unsigned. The two apps then
# run one after the other, as a simulator shares the Mac's own address.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
team="$1" device="$2"
mkdir -p "$3"; folder="$(cd "$3" && pwd)"
kind=phone; [[ "$team" != rehearse ]] || kind=sim
# A window of the Terminal may not know this Node, so its whole path is written down.
node="$(command -v node)"
"$node" -e 'process.exit(process.features.typescript ? 0 : 1)' || { echo "this Node cannot run the judge: 24 or newer is needed"; exit 1; }
command -v xcodegen >/dev/null || { echo "xcodegen is missing"; exit 1; }
if [[ $kind == phone ]]; then
  # The capture over the cable wants the phone's own number, not its name, and a name may hold any letter.
  list="$(mktemp)"; trap 'rm -f "$list"' EXIT
  xcrun devicectl list devices --quiet --json-output "$list" >/dev/null
  number="$(/usr/bin/python3 -I -c '
import json, sys
all = json.load(open(sys.argv[1]))["result"]["devices"]
print(*[d["hardwareProperties"]["udid"] for d in all if d["deviceProperties"].get("name") == sys.argv[2]])' "$list" "$device")"
  [[ -n "$number" && "$number" != *' '* ]] || { echo "not exactly one device with that name: is the iPhone at the cable and trusted?"; exit 1; }
  export PATH="$PATH:/Library/Apple/usr/bin"
  command -v rvictl >/dev/null || { echo "rvictl is missing: open Xcode once and let it install its parts"; exit 1; }
else number="$device"; fi

xcodegen generate --quiet --spec "$here/../app/project.yml" --project "$here/../app"
build() {
  local scheme="$1" where="$2"; shift 2
  xcodebuild build -quiet -project "$here/../app/E23.xcodeproj" -scheme "$scheme" -destination "$where" -derivedDataPath "$folder/build" "$@"
}
if [[ $kind == phone ]]; then
  signed=(-allowProvisioningUpdates "DEVELOPMENT_TEAM=$team" "PRODUCT_BUNDLE_IDENTIFIER=dev.xinubot.e23.$(tr '[:upper:]' '[:lower:]' <<<"$team")")
  build E23Phone 'generic/platform=iOS' "${signed[@]}"
  build E23Mac 'platform=macOS' "${signed[@]}"
  phone="$folder/build/Build/Products/Debug-iphoneos/E23.app"
  xcrun devicectl device install app --device "$number" "$phone"
else
  build E23Phone "platform=iOS Simulator,id=$number" CODE_SIGNING_ALLOWED=NO
  build E23Mac 'platform=macOS' CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=
  phone="$folder/build/Build/Products/Debug-iphonesimulator/E23.app"
  xcrun simctl install "$number" "$phone"
fi
mac="$folder/build/Build/Products/Debug/E23.app"

{
  printf '#!/bin/bash\nhere=%q folder=%q phone=%q mac=%q number=%q node=%q kind=%q\n' "$here" "$folder" "$phone" "$mac" "$number" "$node" "$kind"
  cat <<'S'
clear 2>/dev/null
echo "Is the frame of a free page closed? About ten minutes. Keep the iPhone unlocked and at the cable."
echo "The Mac asks for your password once: that is for recording the network."
sudo -v || exit 1
cd "$folder" || exit 1
rm -rf phone mac result.txt
export E23_SITTING=1
"$here/measure.sh" "$kind" "$phone" phone "$number" >phone.log 2>&1 &
# A simulator has the Mac's own address, so there the Mac's app waits.
[[ $kind == phone ]] || wait
"$here/measure.sh" mac "$mac" mac >mac.log 2>&1 &
echo "Look at the iPhone: it says when to tap."
while jobs -r | grep -q .; do sudo -n -v; sleep 5; done
"$node" "$here/judge.ts" phone mac >result.txt 2>&1
[[ $kind != phone ]] || open -e result.txt
S
} >"$folder/E23.command"
chmod +x "$folder/E23.command"
echo "ready: $folder/E23.command"
