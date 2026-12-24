import Foundation
import Testing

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

  /// Drawn by hand, line for line: the pattern on the band of the signing sheet.
  private static let drawings = ["SealBand.swift"]

  @Test func onlyTheLookNamesLiterals() throws {
    let packages = URL(filePath: #filePath).appending(path: "../../../..").standardized
    let folders = [
      packages.appending(path: "XinuCards/Sources"),
      packages.appending(path: "XinuFeatures/Sources"),
      packages.appending(path: "../../ios/App"), packages.appending(path: "../../ios/Platform"),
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
}
