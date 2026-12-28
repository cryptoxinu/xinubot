import Foundation

/// Device names arrive as one visible line of at most 64 characters (shownText in the daemon).
/// Match outsideName for punctuation and quotation marks. The owner's names never come here.
enum DeviceName {
  private static let marks =
    #"(?:[\p{Quotation_Mark}\u0060\u00b4\u02b9-\u02bf\u02c8-\u02cf\u02dd\u02ee"#
    + #"\u02f4-\u02f6\u0374\u0384\u055a\u055d\u05f3\u05f4\u07f4\u07f5\u1fbd\u1fbf"#
    + #"\u1fef\u1ffd\u1ffe\u2032-\u2037\u2057\u275b-\u2760\u276e\u276f\u2e42\u3003"#
    + #"\ua78c\U0001f676-\U0001f678]\p{M}*)+"#

  private static func inside(_ name: String) -> String {
    name.replacingOccurrences(of: marks, with: "'", options: .regularExpression)
      .replacingOccurrences(of: #"(^|[\s'])\p{M}+"#, with: "$1", options: .regularExpression)
  }

  static func quoted(_ name: String) -> String {
    let words = inside(name).replacingOccurrences(
      of: #"(?![.!?])[\p{Sentence_Terminal}：；]+"#, with: " ", options: .regularExpression)
    let line = inside(words).replacingOccurrences(
      of: #"[.!?…:;]+(?=[\s'])"#, with: " ", options: .regularExpression)
    return "“\(line.split(whereSeparator: \.isWhitespace).joined(separator: " "))”"
  }
}
