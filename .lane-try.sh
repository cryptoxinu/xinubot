# A part that is red is noted, and the next one still runs.
set +e; set -o pipefail
DD="$RUNNER_TEMP/dd"; P=apps/mac-client/XinuMac.xcodeproj
x() { xcodebuild "$@" -project $P -destination 'platform=macOS' -derivedDataPath "$DD" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO; }
said() { grep -aE "error:|✘|recorded an issue|Test run with|Executed|^contrast|TEST (BUILD )?(SUCCEEDED|FAILED)|too small|no name|only \[|without (words|a role)" "$1" | grep -v "^ *Executed 0" | cut -c1-400 | awk '!seen[$0]++' | tail -"${2:-150}"; }
note() { if [ "$1" = 0 ]; then echo "GREEN $2"; else echo "RED $2"; echo "$2" >> "$OUT/red"; fi; }
sign() { codesign --force --deep --sign - "$DD/Build/Products/Debug/XinuMacUITests-Runner.app" 2>&1 | tail -3; }
xcrun swift-format lint --strict --recursive --parallel apps > "$OUT/lint.txt" 2>&1; note $? lint; head -40 "$OUT/lint.txt"
began=$SECONDS
x build-for-testing -scheme XinuMac -IDEBuildingContinueBuildingAfterErrors=YES > "$OUT/build.txt" 2>&1; r=$?; note $r build; [ $r = 0 ] || said "$OUT/build.txt" 60
echo "built in $((SECONDS-began)) s"; began=$SECONDS
[ $r = 0 ] || exit 1
x test-without-building -scheme XinuMac > "$OUT/window.txt" 2>&1; note $? window; said "$OUT/window.txt"; echo "window: $((SECONDS-began)) s"; began=$SECONDS
# Only now: the build of the second scheme takes the tests of the first out of the app.
x build-for-testing -scheme XinuMacAccess -IDEBuildingContinueBuildingAfterErrors=YES > "$OUT/audit-build.txt" 2>&1; r=$?; note $r audit-build; [ $r = 0 ] || { said "$OUT/audit-build.txt" 40; exit 1; }

swift apps/mac-client/Tools/screen.swift; sign
x test-without-building -scheme XinuMacAccess -resultBundlePath "$RUNNER_TEMP/audit.xcresult" > "$OUT/audit.txt" 2>&1; note $? audit; said "$OUT/audit.txt"; echo "audit: $((SECONDS-began)) s"; began=$SECONDS
ls -t ~/Library/Logs/DiagnosticReports 2>/dev/null | head; for f in $(ls -t ~/Library/Logs/DiagnosticReports/Xinu*.ips 2>/dev/null | head -2); do head -c 60000 "$f" > "$OUT/$(basename "$f").txt"; done
screencapture -x "$OUT/screen.png" 2>/dev/null
/usr/bin/log show --last 40m --style compact --predicate 'process == "Xinu Bot" AND (subsystem CONTAINS "com.apple.AppKit" OR subsystem CONTAINS "SwiftUI") AND messageType >= 16' 2>/dev/null | tail -200 | cut -c1-300 > "$OUT/applog.txt"
grep -aE "Test Case .*(passed|failed) \(" "$OUT/audit.txt" | sed 's/.*Test Case//'
xcrun xcresulttool export attachments --path "$RUNNER_TEMP/audit.xcresult" --output-path "$RUNNER_TEMP/kept" >/dev/null 2>&1
mkdir -p "$OUT/pictures"; n=0; for f in "$RUNNER_TEMP"/kept/*.png; do [ -e "$f" ] && [ $n -lt 60 ] && cp "$f" "$OUT/pictures/" && n=$((n+1)); done; echo "$n pictures"
if grep -q testALetterPicks <(grep -a "' failed" "$OUT/audit.txt"); then
# What a letter does on a card with a choice: a look, and no gate.
cp apps/shared/Packages/Look/Sources/Look/ChoiceRow.swift "$RUNNER_TEMP/ChoiceRow.swift"; cp apps/mac-client/UITests/MacAccessTests.swift "$RUNNER_TEMP/MacAccessTests.swift"
perl -0pi -e 's/onTapGesture \{ hasKeyboard = true \}/onTapGesture { NSLog("XB tap"); hasKeyboard = true }/; s/\.focused\(\$hasKeyboard\)\n/.focused(\$hasKeyboard).onChange(of: hasKeyboard) { NSLog("XB keyboard %d", hasKeyboard ? 1 : 0) }\n/; s/(phases: \.down\) \{ press in\n)/$1        let _ = NSLog("XB key %@", press.characters)\n/; s/import SwiftUI\n/import Foundation\nimport SwiftUI\n/' apps/shared/Packages/Look/Sources/Look/ChoiceRow.swift
perl -0pi -e 's/\}\s*\z//' apps/mac-client/UITests/MacAccessTests.swift
CF=apps/shared/Packages/XinuCards/Sources/XinuCards/CardFrame.swift; ST=apps/shared/Packages/XinuCards/Sources/XinuCards/Stage.swift; SE=apps/shared/Packages/XinuSync/Sources/XinuSync/SyncEngine.swift; MS=apps/shared/Packages/XinuFeatures/Sources/Shell/Mac/MacShell.swift
for f in $CF $ST $SE $MS; do cp $f "$RUNNER_TEMP/probe-$(basename $f)"; grep -q '^import Foundation' $f || perl -0pi -e 's/^import /import Foundation\nimport /m' $f; done
perl -0pi -e 's/( +)pick\(index\)\n/$1NSLog("XB pick %d of %d", index, count)\n$1pick(index)\n/; s/(guard press\.modifiers)/let _ = NSLog("XB modifiers %d", press.modifiers.rawValue)\n        $1/' apps/shared/Packages/Look/Sources/Look/ChoiceRow.swift
perl -0pi -e 's/(private func tap\(_ action: CardAction\) \{\n)/$1    NSLog("XB act %@ busy %d", action.id, busy ? 1 : 0)\n/; s/(\.pickedByLetters\(actions\.count\) \{ tap\(actions\[\$0\]\) \})/$1.onAppear { NSLog("XB rows come") }.onDisappear { NSLog("XB rows go") }/' $CF
perl -0pi -e 's/(public func perform\(_ effect: ActionEffect, card: CardRecord\?\) async \{\n)/$1    NSLog("XB perform %@", String(describing: effect))\n    defer { NSLog("XB performed, problem %@", String(describing: problem)) }\n/' $ST
perl -0pi -e 's/(catch DaemonError\.refused\(let body\) \{\n)(\s+if await refused)/$1          NSLog("XB refused %@ %@", item.mutation.route, String(describing: body))\n$2/; s/(try await store\.settle\(item\.id, \.accepted\)\n)/$1            NSLog("XB accepted %@", item.mutation.route)\n/' $SE
perl -0pi -e 's/(private func leave\(\) \{\n)/$1    NSLog("XB escape")\n/' $MS
git diff --stat | tail -8
cat >> apps/mac-client/UITests/MacAccessTests.swift <<'EOF2'
  func testProbeLetters() throws {
    try start("scene.mac.choice", at: "bot.poppy")
    try see("composer.text")
    let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'action.'"))
    func look(_ when: String) {
      let all = app.debugDescription.split(separator: "\n").filter { $0.contains("Keyboard Focused") }
      let card = app.descendants(matching: .staticText).allElementsBoundByIndex.map { $0.label.isEmpty ? "\($0.value ?? "")" : $0.label }
      print("XB words \(when): \(card.suffix(14))")
      print("XB \(when): rows \(rows.count), keyboard at \(all.map { $0.trimmingCharacters(in: .whitespaces).prefix(150) })")
    }
    func click(_ x: CGFloat, _ dx: CGFloat, _ y: CGFloat, _ dy: CGFloat) {
      rows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).withOffset(CGVector(dx: dx, dy: dy)).click()
      Thread.sleep(forTimeInterval: 1)
    }
    look("start")
    app.typeKey("b", modifierFlags: [])
    for (name, x, dx, y, dy) in [("left", 0.0, -8.0, 0.5, 0.0), ("left again", 0, -8, 0.5, 0), ("left edge", 0, -3, 0.9, 0), ("above", 0.5, 0, 0, -5)] {
      click(x, dx, y, dy); look("after a click \(name)")
      app.typeKey("b", modifierFlags: []); Thread.sleep(forTimeInterval: 2); look("after a letter, \(name)")
      if rows.count == 0 { try start("scene.mac.choice", at: "bot.poppy"); try see("composer.text") }
    }
    for turn in 0..<8 { app.typeKey(.tab, modifierFlags: []); Thread.sleep(forTimeInterval: 0.4); look("tab \(turn)") }
    if rows.count > 0 { rows.element(boundBy: 1).click(); Thread.sleep(forTimeInterval: 2); look("after a click on a row") }
    // A new start, and a click on a row as the first answer of all.
    app.terminate(); try start("scene.mac.choice", at: "bot.poppy"); try see("composer.text")
    rows.element(boundBy: 1).click(); Thread.sleep(forTimeInterval: 2); look("a click first")
    app.terminate(); try start("scene.mac.choice", at: "bot.poppy"); try see("composer.text")
    Thread.sleep(forTimeInterval: 6); click(0, -8, 0.5, 0); app.typeKey("b", modifierFlags: []); Thread.sleep(forTimeInterval: 2); look("a letter after 6 seconds")
  }
}
EOF2
x build-for-testing -scheme XinuMacAccess > "$OUT/probe-build.txt" 2>&1; echo "probe build $?"; grep -a "error:" "$OUT/probe-build.txt" | head -5; sign
x test-without-building -scheme XinuMacAccess -only-testing:XinuMacUITests/MacAccessTests/testProbeLetters > "$OUT/probe.txt" 2>&1; grep -a "XB " "$OUT/probe.txt" | cut -c1-900 | head -80
/usr/bin/log show --last 10m --style compact --predicate 'process == "Xinu Bot" AND eventMessage CONTAINS "XB "' 2>/dev/null | cut -c1-330 | head -120
for f in $CF $ST $SE $MS; do cp "$RUNNER_TEMP/probe-$(basename $f)" $f; done
cp "$RUNNER_TEMP/ChoiceRow.swift" apps/shared/Packages/Look/Sources/Look/ChoiceRow.swift; cp "$RUNNER_TEMP/MacAccessTests.swift" apps/mac-client/UITests/MacAccessTests.swift
echo "probe: $((SECONDS-began)) s"; began=$SECONDS
fi
[ ! -e "$OUT/red" ] || { echo "no proofs, as something is red"; exit 1; }

# Each new test goes red without its part of the change. The places are apart, so one build serves them all, and each is
# known by what its own test says.
S=apps/shared/Packages/XinuFeatures/Sources; L=apps/shared/Packages/Look/Sources/Look/Mac/Access.swift
without() { cp "$1" "$OUT/before"; FROM="$2" TO="$3" perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/' "$1"; ! cmp -s "$1" "$OUT/before"; note $? "a proof changes $4"; }
without $S/Shell/Mac/MacShell.swift '        .outOfReach(desk.isTalkBehind)
' '' panel
without $S/Shell/Mac/MacShell.swift '      .outOfReach(desk.isSidebarBehind)
' '' decision
without $S/Shell/Mac/MacShell.swift 'floating.accessibilitySortPriority(2)' 'floating' order
without $S/Roster/BotRow.swift 'return accessibilityLabel(' 'return accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton).accessibilityLabel(' act
without $L 'Compat.isPhone ? [] : .isStaticText' '[]' role
without $L 'Color.clear.contentShape(.rect).onTapGesture(perform: act)' 'Color.clear' click
x build-for-testing -scheme XinuMac > "$OUT/proof-build.txt" 2>&1; note $? proof-build
W=XinuMacTests/WindowTests; U=XinuMacUITests
x test-without-building -scheme XinuMac -only-testing:"$W/nothingBehindAPanelIsInReach()" -only-testing:"$W/nothingBehindADecisionIsInReach()" > "$OUT/proofs.txt" 2>&1
x build-for-testing -scheme XinuMacAccess >> "$OUT/proof-build.txt" 2>&1; note $? proof-audit-build; sign
x test-without-building -scheme XinuMacAccess -only-testing:$U/MacAccessTests/testAFloatingSidebarIsReadFirst -only-testing:$U/MacAccessTests/testNothingBehindADecisionIsRead -only-testing:$U/MacAccessTests/testAFieldTakesClicksAroundItsWords -only-testing:$U/MacAccessTests/testTheTalksAndWhatIsBesideThem -only-testing:$U/MacAccessTests/testThePagesOfTheOwner -only-testing:$U/MacAuditTests/testInLight >> "$OUT/proofs.txt" 2>&1
said "$OUT/proofs.txt" 40
for say in 'the talk is out of reach' 'the search still takes what is typed' 'composer.text"\] at' 'roster.search is still there' 'Action is missing' 'words without a role' 'the composer has the letter'; do grep -aqE "$say" "$OUT/proofs.txt"; note $? "red as it should be: $say"; done
echo "proofs: $((SECONDS-began)) s"
[ ! -e "$OUT/red" ]
