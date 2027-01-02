import Foundation
import SwiftUI
import Testing

@testable import Look
@testable import XinuKit

/// Words on every tint of every bot have 4.5 to 1, in both modes; signs on the full colour have 3 to 1.
@Suite struct TintTests {
  @Test(arguments: AvatarColour.allCases, [false, true])
  func wordsReadOnEveryTint(colour: AvatarColour, isDark: Bool) {
    let tint = BotTint(colour)
    let full = Mix(isDark && colour == .ink ? AvatarColour.inkInTheDark : colour.rgb)
    let ink = Mix(isDark ? Tint.inkDark : Tint.inkLight)
    let text2 = isDark ? Tint.Part.text2.dark : Tint.Part.text2.light
    for ground in [
      Mix(isDark ? Tint.Pair.canvas.dark : Tint.Pair.canvas.light), BotTint.ground(isDark),
    ] {
      var before = 0.0
      for wanted in BotTint.levels {
        let share = tint.share(wanted, isDark: isDark)
        #expect(ink.contrast(full.over(ground, share)) >= 4.5, "\(colour) \(wanted)")
        #expect(share > before + 0.02, "two values of \(colour) look alike")
        before = share
      }
    }
    let lead = tint.leadMix(isDark: isDark)
    #expect(ink.over(lead, text2).contrast(lead) >= 4.5, "\(colour)")
    #expect(Mix(BotTint.sign(on: full.rgb)).contrast(full) >= 3, "\(colour)")
    #expect(ink.contrast(tint.seatMix(isDark: isDark)) >= 4.5, "a seat of \(colour)")
    #expect(Mix(BotTint.words(on: full.rgb)).contrast(full) >= 4.5, "a letter on \(colour)")
    let block = BotTint.blockMix(isDark: isDark)
    #expect(ink.over(block, text2).contrast(block) >= 4.5)
  }

  /// A red check reads as a fault. What is done stands in ink for a bot whose colour is that near to it.
  @Test func whatIsDoneIsNeverRed() {
    #expect(
      AvatarColour.allCases.filter { BotTint($0).isNearDanger } == [.tomato, .tangerine, .berry])
  }
}

/// Every place that a finger can touch is as large as a finger, or as a pointer needs.
@Suite struct TargetTests {
  @Test func everyButtonHasItsTarget() throws {
    let folder = URL(filePath: #filePath).appending(path: "../../../Sources/XinuKit").standardized
    let files = try #require(
      FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil))
    var seen = 0
    for case let file as URL in files where file.pathExtension == "swift" {
      let text = try String(contentsOf: file, encoding: .utf8)
      var before = ""
      for (index, part) in text.components(separatedBy: "Button {").enumerated() {
        defer { before = part }
        // The rows of a menu are the system's own.
        if index == 0 || before.suffix(300).contains("InlinePill(") { continue }
        seen += 1
        // Up to the end of what is chained to the button.
        let chain = part.prefix(1600)
        let isLarge =
          [
            ".target(", "minHeight: ", "height: KitSize.day",
            "RowStyle())\n      .accessibilityLabel",
            // A picture is never drawn smaller than a row.
            "BlobPicture(",
          ]
          .contains { chain.contains($0) }
        #expect(isLarge, "\(file.lastPathComponent): \(part.prefix(80))")
      }
    }
    #expect(seen > 8)
  }
}
