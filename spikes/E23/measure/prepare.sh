#!/bin/bash
# prepare.sh <Apple team> <name of the iPhone> <folder>: for a builder, before the sitting, with the iPhone at the cable. Builds both
# apps signed, puts one on the iPhone, and writes into the folder the one file that the owner opens.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
team="$1" device="$2" folder="$3"
mkdir -p "$folder"
xcodegen generate --quiet --spec "$here/../app/project.yml" --project "$here/../app"
for scheme in E23Phone E23Mac; do
  where='generic/platform=iOS'; [[ $scheme == E23Phone ]] || where='platform=macOS'
  xcodebuild build -quiet -project "$here/../app/E23.xcodeproj" -scheme "$scheme" -destination "$where" -derivedDataPath "$folder/build" \
    -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="dev.xinubot.e23.$(tr '[:upper:]' '[:lower:]' <<<"$team")"
done
phone="$folder/build/Build/Products/Debug-iphoneos/E23.app" mac="$folder/build/Build/Products/Debug/E23.app"
xcrun devicectl device install app --device "$device" "$phone"
# The capture over the cable wants the phone's own number, not its name.
number="$(xcrun devicectl list devices --filter "Name == '$device'" --json-output - 2>/dev/null |
  /usr/bin/python3 -I -c 'import json, sys; print(json.load(sys.stdin)["result"]["devices"][0]["hardwareProperties"]["udid"])')"
cat >"$folder/E23.command" <<S
#!/bin/bash
clear
echo "Is the frame of a free page closed? About ten minutes. Keep the iPhone unlocked and at the cable."
echo "The Mac asks for your password once: that is for recording the network."
sudo -v || exit 1
cd "$folder" && rm -rf phone mac
"$here/measure.sh" phone "$phone" phone "$number" >phone.log 2>&1 &
E23_SITTING=1 "$here/measure.sh" mac "$mac" mac >mac.log 2>&1 &
echo "Look at the iPhone: it says when to tap."
while jobs -r | grep -q .; do sudo -n -v; sleep 5; done
node "$here/judge.ts" phone mac >result.txt
open -e result.txt
S
chmod +x "$folder/E23.command"
echo "ready: $folder/E23.command"
