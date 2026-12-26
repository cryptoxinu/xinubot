# Everything of this lane in one go; a failure does not stop what comes after it.
bad=0
node daemon/test/views/vectors.ts && git diff --exit-code --stat -- proto/vectors || { echo "the shared cases are not those of this commit"; bad=1; }
P="XinuKit XinuFeatures Look XinuStore XinuCards XinuSync XinuRooms"
try() { swift test --package-path "apps/shared/Packages/$1" --scratch-path "$RUNNER_TEMP/$1" > "$OUT/$1.log" 2>&1 && echo "$1 passed" || { echo "$1 failed"; return 1; }; }
row() { local b=0 p; for p in "$@"; do try $p || b=1; done; return $b; }
row XinuKit Look XinuStore & a=$!
row XinuFeatures XinuCards XinuSync XinuRooms & b=$!
wait $a || bad=1
wait $b || bad=1
for p in $P; do echo "== $p"; grep -E "error:|✘|Test run with" "$OUT/$p.log" | sort -u | head -20 || true; done
date +"tests done %H:%M:%S"
pictures() {
W="$RUNNER_TEMP/w"; mkdir -p "$W/shots/Sources/shots" "$W/views"
cat > "$W/shots/Package.swift" <<'END_OF_FILE'
// swift-tools-version: 6.4
import Foundation
import PackageDescription
let p = ProcessInfo.processInfo.environment["XINU_TREE"]! + "/apps/shared/Packages/"
let package = Package(name: "shots", platforms: [.iOS("27.0"), .macOS("27.0")],
  dependencies: [.package(path: p + "XinuKit"), .package(path: p + "Look"), .package(path: p + "XinuProtocol")],
  targets: [.executableTarget(name: "shots", dependencies: ["XinuKit", "Look", "XinuProtocol"])], swiftLanguageModes: [.v6])
END_OF_FILE
cat > "$W/shots/Sources/shots/main.swift" <<'END_OF_FILE'
import Foundation
import ImageIO
import SwiftUI
import UniformTypeIdentifiers
@testable import Look
@testable import XinuKit
import XinuProtocol

extension KitPage {
  #if os(macOS)
    static var wide: CGFloat { 640 }
  #else
    static var wide: CGFloat { 393 }
  #endif
}
struct Fixture: Decodable { let now: String; let view: KitView }
let (folder, out) = (CommandLine.arguments[1], CommandLine.arguments[2])
let bot = BotFace(slug: "atlas", name: "Atlas", shape: .drop, colour: .teal)
let clock = Clock(now: .now, locale: Locale(identifier: "en_GB"), calendar: .init(identifier: .gregorian), timeZone: .gmt)
for file in try FileManager.default.contentsOfDirectory(atPath: folder).sorted() where file.hasSuffix(".json") {
  let f = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: URL(filePath: folder + "/" + file)))
  let now = clock.stamp(f.now).date!
  for (way, side) in [(LayoutDirection.leftToRight, "ltr"), (.rightToLeft, "rtl")] {
  for width in [280, 334, KitPage.wide] as [CGFloat] {
    for (size, name) in [(DynamicTypeSize.large, "l"), (.xLarge, "xl"), (.xxxLarge, "xxxl"), (.accessibility1, "ax1")] {
      let r = ImageRenderer(content: Group { if width == KitPage.wide { KitPage(KitModel(f.view), bot: bot) { _ in } } else { KitCard(KitModel(f.view), bot: bot) { _ in } } }.frame(width: width)
        .background(Tint.canvas).environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
        .environment(\.kitIsPicture, true).environment(\.locale, Locale(identifier: "en_GB")).environment(\.timeZone, .gmt)
        .environment(\.calendar, Calendar(identifier: .gregorian)).environment(\.layoutDirection, way).environment(\.kitNow, now).dynamicTypeSize(size))
      r.scale = 2
      guard let c = r.cgImage else { print("no picture", file, width, name); continue }
      let p = "\(out)/\(file.dropLast(5))-\(Int(width))-\(name)-\(side).png"
      let d = CGImageDestinationCreateWithURL(URL(filePath: p) as CFURL, UTType.png.identifier as CFString, 1, nil)!
      CGImageDestinationAddImage(d, c, nil); _ = CGImageDestinationFinalize(d)
    }
  }
  }
}
END_OF_FILE
cat > "$W/views/27-parts.json" <<'END_OF_FILE'
{"now": "2027-03-11T09:41", "view": {"v": 1, "id": "vw_01JZ0000000000000000000027", "rev": 1, "title": "Ferries to the island", "asOf": 1804758060000, "lead": "t", "blocks": [{"type": "table", "id": "t", "title": "Saturday", "sort": "total", "total": ["total"], "columns": [{"key": "n", "title": "Ferry"}, {"key": "by", "title": "Company"}, {"key": "price", "title": "Price", "kind": "money", "unit": "EUR"}, {"key": "fees", "title": "Fees", "kind": "money", "unit": "EUR"}, {"key": "total", "title": "Total", "kind": "sum", "unit": "EUR", "of": ["price", "fees"]}], "rows": [{"id": "a", "cells": {"n": "Morning star", "by": "Larkwing", "price": 95}}, {"id": "b", "cells": {"n": "Seagull", "by": "Marlin Lines", "price": 212, "fees": 14}}, {"id": "c", "cells": {"n": "Night boat", "by": "Larkwing", "price": 130, "fees": 0}}]}], "actions": []}}
END_OF_FILE
cat > "$W/views/28-included.json" <<'END_OF_FILE'
{"now": "2027-03-11T09:41", "view": {"v": 1, "id": "vw_01JZ0000000000000000000028", "rev": 1, "title": "Ferries to the island", "asOf": 1804758060000, "lead": "t", "blocks": [{"type": "table", "id": "t", "title": "Saturday", "sort": "total", "total": ["total"], "columns": [{"key": "n", "title": "Ferry"}, {"key": "by", "title": "Company"}, {"key": "price", "title": "Price", "kind": "money", "unit": "EUR"}, {"key": "fees", "title": "Fees", "kind": "money", "unit": "EUR"}, {"key": "total", "title": "Total", "kind": "sum", "unit": "EUR", "of": ["price", "fees"]}], "rows": [{"id": "a", "cells": {"n": "Morning star", "by": "Larkwing", "price": 95, "fees": "included"}}, {"id": "b", "cells": {"n": "Seagull", "by": "Marlin Lines", "price": 212, "fees": 14}}, {"id": "c", "cells": {"n": "Night boat", "by": "Larkwing", "price": 130, "fees": 0}}]}, {"type": "stat", "id": "under", "label": "Ferries under 200 EUR", "value": {"rule": "count", "of": {"block": "t"}, "where": {"field": "total", "atMost": 200}}}], "actions": []}}
END_OF_FILE
cat > "$W/views/25-currency.json" <<'END_OF_FILE'
{"example": 23, "name": "Bills in March", "wish": "", "bot": "atlas", "now": "2027-03-11T09:41", "view": {"v": 1, "id": "vw_01JZ0000000000000000000025", "rev": 1, "title": "Bills in March", "asOf": 1804758060000, "lead": "bills", "blocks": [{"type": "table", "id": "bills", "title": "Paid and due", "total": ["refund", "cost"], "columns": [{"key": "what", "title": "What"}, {"key": "refund", "title": "Refund", "kind": "money"}, {"key": "cost", "title": "Cost", "kind": "money", "unit": "EUR"}], "rows": [{"cells": {"what": "Rent", "cost": 900, "refund": 120}}, {"cells": {"what": "Power", "refund": 15.5}}, {"cells": {"what": "Water", "cost": 40}}]}], "actions": []}}
END_OF_FILE
sim=$(xcrun simctl list devices available "iOS $SIM_OS" | grep -F "$SIM_DEVICE (" | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl boot "$sim" || true
XINU_TREE="$GITHUB_WORKSPACE" swift build --package-path "$W/shots" --scratch-path "$W/b" --sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  --triple arm64-apple-ios27.0-simulator --product shots > "$OUT/shots.log" 2>&1 || { grep error: "$OUT/shots.log" | sort -u | head; exit 1; }
xcrun simctl bootstatus "$sim" -b > /dev/null
mkdir -p "$OUT/phone" "$OUT/mac"
xcrun simctl spawn "$sim" "$W/b/debug/shots" "$W/views" "$OUT/phone"
XINU_TREE="$GITHUB_WORKSPACE" swift run --package-path "$W/shots" --scratch-path "$W/m" shots "$W/views" "$OUT/mac" > "$OUT/mac.log" 2>&1 || { grep error: "$OUT/mac.log" | sort -u | head; exit 1; }
ls "$OUT/phone" "$OUT/mac"
}
(pictures) || { echo "pictures failed"; bad=1; }
date +"pictures done %H:%M:%S"
# Last, for it changes the source: without the repairs of step 2 and of the row the tests see it.
S=apps/shared/Packages/XinuKit/Sources/XinuKit
sed -i '' -e 's/^    known\[key\] = lacked$/    known[key] = nil/' -e 's/if !words.isEmpty, rankedBy/if words.isEmpty, rankedBy/' $S/Rules/Parts.swift
# Every path is walked again; eleven sums that name each other would then take hours.
sed -i '' -e 's/arguments: Shape.allCases/arguments: [Shape.allBefore]/' apps/shared/Packages/XinuKit/Tests/XinuKitTests/PartsTests.swift
sed -i '' -e 's/filter.hasEnds else/filter.hasEnds, rows.isEmpty else/' -e 's/view.counted(\$0.unfiltered/view.rows(of: $0.unfiltered/' $S/Rules/Derive.swift
sed -i '' -e 's/let rows = view.counted(block/let rows = view.rows(of: block/' $S/Rules/Operands.swift
sed -i '' -e 's/words.isUnsaid(\$0) ? words.head(\$0) : \$0.title/$0.title/' $S/Act/Copy.swift
sed -i '' -e 's/max(room - taken.reduce/max(room - rest.reduce/' $S/Draw/Beside.swift
git diff --stat -- apps | cat
swift test --package-path apps/shared/Packages/XinuKit --scratch-path "$RUNNER_TEMP/XinuKit" --filter 'PartsTests|aWordInACellIsReadAsItStands|whatIsCopied|aPartInARowIsNeverDrawnAlone|VectorTests|aRowIsAsWideAsItsPlace' > "$OUT/without.log" 2>&1 && { echo "the tests pass without the repairs"; bad=1; } || true
echo "== without the repairs"; grep -E "error:|✘ (Test|Suite).*failed after" "$OUT/without.log" | cut -c1-160 | sort -u | head -20 || true
exit $bad
