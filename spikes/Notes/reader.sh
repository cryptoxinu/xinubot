#!/bin/bash
# reader.sh <folder for the result>: does the code with which the Mac app reads Notes say what is there? On a Mac of GitHub's
# alone, with made-up notes. Red when one check fails or did not run.
set -uo pipefail
out="${1:?usage: reader.sh <folder>}"
source "$(cd "$(dirname "$0")" && pwd)/parts.sh"
root="$(cd "$here/../.." && pwd)"
said="$out/reader.txt"
: > "$said"

part 'the code of the Mac app as a small app'
mkdir -p "$work/reader/Sources/reader"
cp "$root"/apps/mac-client/Platform/Notes/*.swift "$here/reader/main.swift" "$work/reader/Sources/reader/"
cat > "$work/reader/Package.swift" <<P
// swift-tools-version: 6.4
import PackageDescription
let package = Package(
  name: "reader", platforms: [.macOS("27.0")],
  dependencies: [
    .package(path: "$root/apps/shared/Packages/XinuProtocol"), .package(path: "$root/apps/shared/Packages/XinuPlatform"),
  ],
  targets: [
    .executableTarget(
      name: "reader",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"), .product(name: "XinuPlatform", package: "XinuPlatform"),
      ])
  ], swiftLanguageModes: [.v6])
P
swift build --package-path "$work/reader" 2>&1 | tail -30
cp "$work/reader/.build/debug/reader" "$work/reader-program" || exit 1
xcrun swiftc -O -swift-version 5 "$here/main.swift" -o "$work/notes-trial" || exit 1
build maker "$EVENTS$EXCEPTION"
program=reader-program
build reader "$EVENTS$EXCEPTION"
build refused "$EVENTS$EXCEPTION"

part 'made-up notes'
open -g -a Notes; sleep 15
for where in 'sheet 1 of window 1' 'window 1'; do # the welcome of a first start
  osascript -e "tell application \"System Events\" to tell process \"Notes\" to click (first button of $where whose name is \"Continue\")" 2>&1
done
answered 'Allow' 60 maker count
answered 'OK' 45 maker count
ask 120 maker make 'Trial note'
ask 180 maker exact
ask 180 maker places | tee "$work/places.txt"
ask 60 maker make 'Lock me'
thrown=$(sed -n 's/^.*a note: [0-9]* ms: \(x-coredata[^ ]*\).*/\1/p' "$work/places.txt" | head -1)
echo "thrown away: $thrown"

part 'Notes does not run: the reader starts it, and macOS asks'
pkill -x Notes; sleep 3
answered 'Allow' 90 reader reason | tee -a "$said"
answered 'OK' 45 reader reason | tee -a "$said"
part 'refused'
answered 'Don' 90 refused reason | tee -a "$said"
ask 60 refused reason | tee -a "$said"
part 'what it says'
ask 240 reader all "$thrown" | tee -a "$said"
part 'many'
ask 900 maker seed 1000
ask 120 reader many | tee -a "$said"
part 'a locked note'
ask 60 maker show 'Lock me'
bash "$here/lock.sh" "$out" 2>&1 | sed 's/^/  [lock] /'
ask 60 maker read 'Lock me'
ask 90 reader locked | tee -a "$said"
part 'end'
good=$(grep -c '\] ok: ' "$said"); bad=$(grep -c '\] NOT: ' "$said")
echo "checks: $good ok, $bad not"
grep '\] NOT: ' "$said"
grep -q '\[reader reason\] reason: none' "$said" || { echo 'the reader was never let in'; exit 1; }
grep -q '\[refused reason\] reason: refused' "$said" || { echo 'a refusal was not told'; exit 1; }
[ "$bad" = 0 ] && [ "$good" -ge 25 ]
