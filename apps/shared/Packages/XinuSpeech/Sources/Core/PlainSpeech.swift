import Foundation

/// Turns the text of a bot into sentences that can be spoken. What only makes sense on the screen is named and not read.
public enum PlainSpeech {
  static let code = "Code is on screen."
  static let secret = "There is a code on screen."

  /// The sentences that are complete. While the text still grows its last one is not.
  public static func sentences(_ markdown: String, isWhole: Bool) -> [String] {
    var lines = markdown.replacing("\r\n", with: "\n").components(separatedBy: "\n")
    // A line is complete when the next one has begun.
    let open = isWhole ? nil : lines.popLast()
    var reader = Reader()
    for line in lines { reader.take(line) }
    if let open { reader.takeOpen(open) } else { reader.end() }
    let said = reader.said
    return said.indices.map { at in
      let before = at > 0 ? said[at - 1] : ""
      return hidesCode(said[at], after: before) ? secret : said[at]
    }
  }

  private struct Reader {
    var said: [String] = []
    private var fence: String?
    private var rows = 0
    private var isTable = false

    mutating func take(_ line: String) {
      let line = line.trimmingCharacters(in: .whitespaces)
      if let fence {
        if line.hasPrefix(fence) { self.fence = nil }
        return
      }
      if let mark = ["```", "~~~"].first(where: line.hasPrefix) {
        endTable()
        fence = mark
        said.append(PlainSpeech.code)
        return
      }
      if line.hasPrefix("|") {
        isTable = true
        if !line.allSatisfy({ "|-: ".contains($0) }) { rows += 1 }
        return
      }
      endTable()
      guard !isRule(line) else { return }
      said += PlainSpeech.split(PlainSpeech.words(line), isWhole: true)
    }

    /// The line that is still being written: up to its last sentence that has surely ended.
    mutating func takeOpen(_ line: String) {
      let line = line.trimmingCharacters(in: .whitespaces)
      guard fence == nil, !["|", "```", "~~~"].contains(where: line.hasPrefix), !line.isEmpty else {
        return
      }
      endTable()
      var end = line.endIndex
      while let cut = line[..<end].lastIndex(where: \.isWhitespace) {
        let part = String(line[..<cut])
        if PlainSpeech.isClosed(part) {
          said += PlainSpeech.split(PlainSpeech.words(part + " ") + " ", isWhole: false)
          return
        }
        end = cut
      }
    }

    mutating func end() { endTable() }

    private mutating func endTable() {
      guard isTable else { return }
      // The first row names the columns.
      let count = max(rows - 1, 0)
      said.append("A table with \(count) \(count == 1 ? "row" : "rows") is on screen.")
      (isTable, rows) = (false, 0)
    }

    private func isRule(_ line: String) -> Bool {
      line.count >= 3
        && ["-", "*", "_"].contains { mark in
          line.allSatisfy { String($0) == mark || $0 == " " }
        }
    }
  }

  /// No link and no code begins in it that ends behind it.
  private static func isClosed(_ part: String) -> Bool {
    func count(_ mark: Character) -> Int { part.count { $0 == mark } }
    return count("[") == count("]") && count("(") == count(")") && count("`").isMultiple(of: 2)
      && !part.hasSuffix("]")
  }

  /// One line without its marks.
  static func words(_ line: String) -> String {
    var line = line
    line.replace(/^(?:>\s*)+/, with: "")
    line.replace(/^#{1,6}\s+/, with: "")
    line.replace(/^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, with: "")
    line.replace(/!\[([^\]]*)\]\([^)]*\)/) {
      $0.output.1.isEmpty ? "A picture" : String($0.output.1)
    }
    line.replace(/\[([^\]]+)\]\([^)]*\)/) { String($0.output.1) }
    line.replace(/<?\bhttps?:\/\/[^\s>)]+>?/, with: "a link")
    line.replace(/`([^`]*)`/) { String($0.output.1) }
    line.replace(/\*\*|__|~~/, with: "")
    line.replace(/(^|[\s(“"])[*_](\S)/) { "\($0.output.1)\($0.output.2)" }
    line.replace(/(\S)[*_](?=$|[\s.,;:!?)”"])/) { String($0.output.1) }
    return line.trimmingCharacters(in: .whitespaces)
  }

  /// After these a full stop ends nothing.
  private static let short: Set<String> = [
    "mr", "mrs", "ms", "dr", "prof", "st", "vs", "etc", "eg", "ie", "approx", "inc", "ltd",
  ]

  static func split(_ line: String, isWhole: Bool) -> [String] {
    var all: [String] = []
    var now = ""
    let letters = Array(line)
    for (at, letter) in letters.enumerated() {
      now.append(letter)
      guard endsHere(now, before: letters[(at + 1)...]) else { continue }
      all.append(now)
      now = ""
    }
    if isWhole { all.append(now) }
    return all.map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { $0.contains { $0.isLetter || $0.isNumber } }
  }

  private static func endsHere(_ words: String, before rest: ArraySlice<Character>) -> Bool {
    let next = rest.first
    let bare = words.trimmingSuffix { "\"”’)»".contains($0) }
    guard let mark = bare.last else { return false }
    // These scripts leave no gap between two sentences.
    if "。！？".contains(mark) { return next.map { !"。！？”」』）".contains($0) } ?? true }
    guard ".!?…".contains(mark), next?.isWhitespace == true else { return false }
    guard mark == "." else { return true }
    let last = bare.dropLast().split(whereSeparator: \.isWhitespace).last.map(String.init) ?? ""
    let plain = last.lowercased().filter { $0.isLetter || $0.isNumber }
    if short.contains(plain) { return false }
    // "No. 5" is a number, and any other "No." is an answer.
    if plain == "no", rest.first(where: { !$0.isWhitespace })?.isNumber == true { return false }
    // An initial, as in "J. Smith".
    return !(plain.count == 1 && plain.allSatisfy(\.isLetter) && last.first?.isUppercase == true)
  }

  /// A code for signing in is for the eyes of the owner, and others may listen.
  static func hidesCode(_ sentence: String, after before: String) -> Bool {
    (before + " " + sentence).contains(/(?i)\b(?:code|passcode|password|pin|otp)\b/)
      && sentence.contains(/\b(?:\d{4,8}|\d{3}[ \-]\d{3}|(?=[A-Z0-9]*\d)[A-Z0-9]{5,10})\b/)
  }
}

extension StringProtocol {
  fileprivate func trimmingSuffix(while matches: (Character) -> Bool) -> SubSequence {
    var end = endIndex
    while end > startIndex, matches(self[index(before: end)]) { end = index(before: end) }
    return self[..<end]
  }
}
