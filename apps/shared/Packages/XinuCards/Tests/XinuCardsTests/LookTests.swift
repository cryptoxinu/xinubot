import Foundation
import Testing

@testable import XinuCards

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

  /// Drawn by hand, line for line: the app's mark, and the pictures of the invented pages in the demo.
  private static let drawings = ["SealMark.swift", "Drawings.swift"]

  @Test func onlyTheLookNamesLiterals() throws {
    let packages = URL(filePath: #filePath).appending(path: "../../../..").standardized
    let folders = [
      packages.appending(path: "XinuCards/Sources"),
      packages.appending(path: "XinuFeatures/Sources"),
      packages.appending(path: "../../ios/App"), packages.appending(path: "../../ios/Platform"),
      packages.appending(path: "../../mac-client/App"),
      packages.appending(path: "../../mac-client/Platform"),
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

  /// A bot must not be able to look like the app when it asks for a signature.
  @Test func theMarkStandsAlone() throws {
    let packages = URL(filePath: #filePath).appending(path: "../../../..").standardized
    for folder in ["XinuCards/Sources", "XinuFeatures/Sources"] {
      let files = try #require(
        FileManager.default.enumerator(
          at: packages.appending(path: folder), includingPropertiesForKeys: nil))
      for case let file as URL in files where file.pathExtension == "swift" {
        if file.path.contains("/Signing/") || file.lastPathComponent == "ApprovalModule.swift" {
          continue
        }
        let text = try String(contentsOf: file, encoding: .utf8)
        #expect(!text.contains("SealMark"), "\(file.lastPathComponent)")
        if ["Tint.swift", "CardHarness.swift"].contains(file.lastPathComponent) { continue }
        #expect(!text.contains("Tint.seal"), "\(file.lastPathComponent)")
      }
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
      #expect(value(.seal).contrast(ground) >= 4.5)
    }
  }
}

/// A colour as three parts of light, for the sums of contrast.
private struct Mix {
  let parts: [Double]

  init(_ rgb: UInt32) { parts = [16, 8, 0].map { Double((rgb >> $0) & 255) / 255 } }
  private init(parts: [Double]) { self.parts = parts }

  func over(_ ground: Mix, _ share: Double) -> Mix {
    Mix(parts: zip(parts, ground.parts).map { $0 * share + $1 * (1 - share) })
  }

  private var light: Double {
    let linear = parts.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  }

  func contrast(_ other: Mix) -> Double {
    let (high, low) = (max(light, other.light), min(light, other.light))
    return (high + 0.05) / (low + 0.05)
  }
}
