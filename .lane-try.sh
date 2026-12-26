set +e
P=apps/shared/Packages
s() { echo "$1 $2" >> "$OUT/sum.txt"; }
export XINU_PICTURES="$OUT/pictures" XINU_PICTURES_ALL=1; mkdir -p "$OUT/pictures"
one() { # package, filter
  swift build --build-tests --package-path "$P/$1" --scratch-path "$RUNNER_TEMP/$1" > "$OUT/build-$1.txt" 2>&1; local b=$?; s "build-$1" $b
  [ $b = 0 ] || return
  swift test --skip-build --package-path "$P/$1" --scratch-path "$RUNNER_TEMP/$1" ${2:+--filter "$2"} ${3:+--skip "$3"} > "$OUT/test-$1.txt" 2>&1; s "test-$1" $?
}
app() { # name, project, scheme, destination
  xcodebuild build -quiet -project "$2" -scheme "$3" -configuration Debug -destination "$4" -derivedDataPath "$RUNNER_TEMP/dd-$1" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/$1.txt" 2>&1; s "$1" $?
}
node evals/live/look/draw.ts 7 "$OUT/look" > "$OUT/draw.txt" 2>&1; s pages $?
pnpm xcode:generate > "$OUT/generate.txt" 2>&1
cat > "$P/XinuFeatures/Tests/XinuFeaturesTests/ProbeMenu.swift" <<'PROBE'
import AppKit
import Look
import SwiftUI
import Testing
@testable import XinuFeatures
@MainActor @Suite struct ProbeMenu {
  @Test func whatAMenuSays() {
    let plain = WordMenu(id: "a") { Button("One") {} } words: { Text("Kept") }
    let host = NSHostingView(rootView: VStack { plain; plain.accessibilityLabel("Kept"); Button("Keep") {} }.frame(width: 300))
    let window = NSWindow(contentRect: NSRect(x: -9000, y: -9000, width: 300, height: 300), styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = host
    window.orderFrontRegardless()
    NSApplication.shared.perform(Selector(("accessibilitySetValue:forAttribute:")), with: true as NSNumber, with: "AXEnhancedUserInterface")
    RunLoop.main.run(until: .now.addingTimeInterval(0.5))
    func walk(_ e: NSObject, _ deep: Int) {
      func get(_ n: String) -> Any? { e.responds(to: Selector((n))) ? e.perform(Selector((n)))?.takeUnretainedValue() : nil }
      print("PROBE", String(repeating: " ", count: deep), type(of: e), get("accessibilityRole") ?? "-", "label:", get("accessibilityLabel") ?? "-", "title:", get("accessibilityTitle") ?? "-")
      for n in get("accessibilityAttributeNames") as? [String] ?? [] where !["AXParent", "AXWindow", "AXTopLevelUIElement", "AXChildren"].contains(n) {
        let ask = Selector(("accessibilityAttributeValue:"))
        if e.responds(to: ask), let v = e.perform(ask, with: n)?.takeUnretainedValue() { print("PROBE", String(repeating: " ", count: deep), "  ", n, "=", String(describing: v).prefix(80)) }
      }
      for c in get("accessibilityChildren") as? [NSObject] ?? [] { walk(c, deep + 1) }
    }
    walk(host, 0)
    window.close()
  }
}
PROBE
# Two lines beside each other: no part of one reads what the other builds.
(XINU_LOOK_PAGES="$OUT/look" one XinuKit '' HostileTests
 (swift test --skip-build --package-path "$P/XinuKit" --scratch-path "$RUNNER_TEMP/XinuKit" --filter HostileTests > "$OUT/test-hostile.txt" 2>&1; s test-hostile $?) & odd=$!
 one Look; one XinuCards
 app desk apps/mac-client/XinuMac.xcodeproj XinuMac 'platform=macOS'; wait $odd) &
(one XinuFeatures 'ViewTests|PlainViewTests|KeptView|HeldRemindersTests|FeatureContract|ViewTimerTests|ProbeMenu|OpenedCardTests|ViewerOpens'
 one XinuStore KeptViewTests; one XinuSync KeptViewTests
 (cd "$P/XinuKit" && TEST_RUNNER_XINU_PICTURES="$OUT/pictures-phone" TEST_RUNNER_XINU_PICTURES_ALL=1 xcodebuild test -scheme XinuKit -destination "platform=iOS Simulator,OS=27.2,name=iPhone 17" \
   -only-testing:XinuKitTests/PictureTests -only-testing:XinuKitTests/TileTests -only-testing:XinuKitTests/PlaceTests -only-testing:XinuKitTests/TimerTests \
   -derivedDataPath "$RUNNER_TEMP/dd-kit" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO) > "$OUT/test-kit-phone.txt" 2>&1; s kit-phone $?
 (cd "$P/XinuFeatures" && TEST_RUNNER_XINU_PICTURES="$OUT/pictures-phone" TEST_RUNNER_XINU_PICTURES_ALL=1 xcodebuild test -scheme XinuFeatures-Package -destination "platform=iOS Simulator,OS=27.2,name=iPhone 17" \
   -only-testing:XinuFeaturesTests/PlainViewTests -only-testing:XinuFeaturesTests/KeptViewsTests \
   -derivedDataPath "$RUNNER_TEMP/dd-kit" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO) > "$OUT/test-features-phone.txt" 2>&1; s features-phone $?
 app phone apps/ios/XinuPhone.xcodeproj XinuPhone 'generic/platform=iOS Simulator') &
wait
cat "$OUT/sum.txt"; grep -h "PROBE" "$OUT/test-XinuFeatures.txt" | cut -c1-200 | head -90
grep -hE "\.swift:[0-9]+:[0-9]+: .*error:|^macro.*error:|xcodebuild: error" "$OUT"/build-*.txt "$OUT/phone.txt" "$OUT/desk.txt" "$OUT/test-kit-phone.txt" "$OUT/test-features-phone.txt" | sed "s|$PWD/||" | sort -u | head -80
grep -hE "✘|recorded an issue|Expectation failed|is missing|Test run with|Executed [0-9]+ tests" "$OUT"/test-*.txt | cut -c1-400 | sort -u | head -120
grep -q ' [1-9][0-9]*$' "$OUT/sum.txt" && exit 1
exit 0
