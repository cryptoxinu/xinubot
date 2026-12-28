import Foundation
import Testing
import XinuCompat

@testable import Look

/// Another look has to be a change of the folder `Look` and of a few views, so no other view may bring its own colour,
/// letter, corner, movement, glass or button.
@Suite struct LookTests {
  private static let literals: [(what: String, pattern: String)] = [
    ("font", #"\.font\(\.|\.system\(size|Font\."#),
    (
      "colour",
      #"\bColor\((?!\s*\))|\bColor\.(?!primary\b|clear\b)|(foregroundStyle|tint|fill|background)\(\.(?!tint\b|clear\b)[a-z]"#
    ),
    ("number for a colour", #"0x[0-9A-Fa-f]{6}\b"#),
    ("corner", #"cornerRadius"#),
    ("glass", #"glassEffect|Material\b"#),
    ("button", #"\.bordered|buttonBorderShape"#),
    (
      "size", #"(padding|spacing|[wW]idth|[hH]eight|opacity)(\(|: )(\.[a-z]+, )?-?(?!0\b|1\))[0-9]"#
    ),
    ("movement", #"Animation\.|\.(snappy|smooth|spring|bouncy|ease[A-Z]\w*|linear)\b"#),
  ]

  /// Drawn by hand, line for line: the app’s mark with its colour.
  private static let drawings = ["SealMark.swift", "SealTint.swift"]

  @Test func onlyTheLookNamesLiterals() throws {
    let packages = URL(filePath: #filePath).appending(path: "../../../..").standardized
    let folders = [
      packages.appending(path: "XinuCards/Sources"), packages.appending(path: "XinuCards/Testing"),
      packages.appending(path: "XinuSeal/Sources"),
      packages.appending(path: "XinuFeatures/Sources"), packages.appending(path: "XinuKit/Sources"),
      packages.appending(path: "XinuRooms/Sources"),
      packages.appending(path: "../../ios/App"), packages.appending(path: "../../ios/Platform"),
      packages.appending(path: "../../ios/ShareExtension"),
      packages.appending(path: "../../ios/Widgets"),
      packages.appending(path: "../../ios/Packages/XinuShared/Sources"),
      packages.appending(path: "../../mac-client/App"),
      packages.appending(path: "../../mac-client/Platform"),
      packages.appending(path: "../../mac-client/MenuBar"),
      packages.appending(path: "../../mac-client/QuickAsk"),
    ].map(\.standardized)
    var seen = 0
    for folder in folders {
      let files = try #require(
        FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil))
      for case let file as URL in files where file.pathExtension == "swift" {
        if file.path.contains("/Look/") || Self.drawings.contains(file.lastPathComponent) {
          continue
        }
        seen += 1
        let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
        for (number, line) in lines.enumerated() where !line.contains("///") {
          for (what, pattern) in Self.literals {
            let found = line.range(of: pattern, options: .regularExpression)
            #expect(
              found == nil, "\(file.lastPathComponent):\(number + 1) has its own \(what): \(line)")
          }
        }
      }
    }
    #expect(seen > 30)
  }

  /// Under its tile, above it where the page ends, and on the page in every case.
  @Test func whatBelongsToATileStaysOnThePage() {
    let page = CGRect(x: 0, y: 0, width: 1000, height: 700)
    let size = CGSize(width: 232, height: 300)
    func corner(_ x: CGFloat, _ y: CGFloat, high: CGFloat = 300) -> CGPoint {
      TilePlace.corner(
        of: CGSize(width: size.width, height: high),
        under: CGRect(x: x, y: y, width: 224, height: 76), in: page)
    }
    #expect(corner(40, 100) == CGPoint(x: 36, y: 184))
    #expect(corner(40, 500) == CGPoint(x: 36, y: 192))
    #expect(corner(900, 100).x == 760)
    #expect(corner(40, 300, high: 400) == CGPoint(x: 36, y: 292))
    #expect(corner(40, 300, high: 900).y == 8)
  }

  @MainActor @Test(arguments: QuietAction.Act.allCases)
  func everyQuietActHasASignTheSystemKnows(act: QuietAction.Act) {
    #expect(act.symbol.map(Compat.symbolExists) ?? (act == .stop))
  }

  /// A white page behind the camera is the worst that can lie under its words.
  @MainActor @Test func wordsOverTheCameraAreReadable() {
    let white = Mix(0xFF_FFFF)
    let black = Mix(0)
    let ground = Mix(Tint.cameraBlockInk).over(
      black.over(white, Viewfinder.shade), Tint.cameraBlockPart)
    #expect(white.contrast(ground) >= 4.5)
    #expect(white.over(ground, Tint.onCameraLinePart).contrast(ground) >= 4.5)
  }

  /// The words of a message on its way: the whole bubble is pale.
  @Test(arguments: [false, true]) func aMessageOnItsWayIsReadable(inTheDark isDark: Bool) {
    func value(_ pair: Tint.Pair) -> Mix { Mix(isDark ? pair.dark : pair.light) }
    let page = value(.canvas)
    let (words, bubble) = (value(.canvas), value(.ink))
    #expect(
      words.over(page, Fade.waiting).contrast(bubble.over(page, Fade.waiting)) >= 4.5)
  }

  /// A button that is switched off says what the last step will open. The words of the pale ones are `text2`, which is
  /// looked at below on every ground.
  @Test(arguments: [false, true]) func aSwitchedOffButtonIsReadable(inTheDark isDark: Bool) {
    func value(_ pair: Tint.Pair) -> Mix { Mix(isDark ? pair.dark : pair.light) }
    let words = Mix(isDark ? Tint.inkLight : 0xFF_FFFF)
    for page in [value(.canvas), value(.side), value(.raised)] {
      #expect(words.contrast(value(.ink).over(page, Fade.disabled)) >= 4.5)
    }
  }

  /// A thing at home that is silent has a pale sign. What it is stands in words, which are as readable as any, on the
  /// page and inside a card.
  @Test(arguments: [false, true]) func aSilentThingIsReadable(inTheDark isDark: Bool) {
    func value(_ pair: Tint.Pair) -> Mix { Mix(isDark ? pair.dark : pair.light) }
    func part(_ part: Tint.Part) -> Double { isDark ? part.dark : part.light }
    let ink = value(.ink)
    for ground in [value(.raised), ink.over(value(.canvas), part(.fillSoft))] {
      #expect(ink.over(ground, part(.text2)).contrast(ground) >= 4.5)
    }
  }

  /// Text has 4.5 to 1 on every ground it can lie on, in both modes.
  @Test(arguments: [false, true]) func textIsReadable(inTheDark isDark: Bool) {
    typealias Pair = Tint.Pair
    typealias Part = Tint.Part
    func value(_ pair: Pair) -> Mix { Mix(isDark ? pair.dark : pair.light) }
    func part(_ part: Part) -> Double { isDark ? part.dark : part.light }
    let ink = value(.ink)
    var grounds = [value(.canvas), value(.side), value(.raised)]
    for ground in grounds {
      grounds.append(ink.over(ground, part(.bubble)))
      grounds.append(ink.over(ground, part(.fill)))
    }
    for ground in grounds {
      #expect(ink.contrast(ground) >= 4.5)
      #expect(ink.over(ground, part(.text2)).contrast(ground) >= 4.5)
    }
    let soft = isDark ? Tint.dangerSoftPart.dark : Tint.dangerSoftPart.light
    for ground in [value(.canvas), value(.raised)] {
      #expect(value(.danger).contrast(ground) >= 4.5)
      #expect(value(.danger).contrast(value(.danger).over(ground, soft)) >= 4.5)
    }
  }
}
