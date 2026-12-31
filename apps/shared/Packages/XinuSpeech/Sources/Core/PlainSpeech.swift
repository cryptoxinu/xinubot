import Foundation

/// Turns the text of a bot into sentences that can be spoken. Others may listen, so what is for the eyes of the owner is
/// named and not read, in whatever language it stands: long numbers and codes, tables, quoted words and addresses.
public enum PlainSpeech {
  static let code = "There is a code in the text."
  static let table = "There is a table in the text."
  static let quote = "There is a quote in the text."
  static let address = "There is an address in the text."
  /// Whoever reads says each of these once in a reply.
  static let notices: Set<String> = [code, table, quote, address]

  public static func sentences(_ markdown: String) -> [String] {
    var reader = Reader(lines: lines(markdown))
    return reader.read()
  }

  // MARK: While it is written

  /// The part of an unfinished text whose sentences stay as they are, whatever comes behind it. With `isFirst` a part of a
  /// long first sentence will do, so that nobody waits for its end.
  static func settled(_ running: String, isFirst: Bool) -> String {
    var lines = running.components(separatedBy: "\n")
    let last = lines.removeLast()
    // Only a line without a cell ends a table, and until then the lines below say whether the first one is its head.
    let cells = lines.reversed().prefix { $0.contains("|") }.count
    if cells > 0 { return lines.dropLast(cells).map { $0 + "\n" }.joined() }
    return lines.map { $0 + "\n" }.joined() + ended(last, isFirst: isFirst && lines.isEmpty)
  }

  /// What comes after one of these can change what the line is, so from there on the whole line is waited for.
  private static let undecided: Set<Character> = [
    "|", "`", "<", "[", "*", "_", "~", "\"", "“", "”", "„", "«", "»", "‹", "「", "『",
  ]
  /// Fewer words sound cut off.
  private static let fewestWords = 8

  /// What of a line is read before the rest of it is there. The finished text is read by the same rule: such words stay
  /// words, also when the line becomes a row of a table behind them.
  private static func ended(_ line: String, isFirst: Bool) -> String {
    let letters = Array(line)
    let end = letters.indices.first { isUndecided(letters, at: $0) } ?? letters.count
    var (now, cut) = ("", 0)
    for at in 0..<end {
      now.append(letters[at])
      let rest = letters[(at + 1)...]
      guard endsHere(now, before: rest), rest.contains(where: { !$0.isWhitespace }),
        // The number of an item is no sentence, and is not read.
        cut > 0 || !now.contains(/^\s*(?:#{1,6}\s+)?\d{1,3}\.$/)
      else { continue }
      (now, cut) = ("", at + 1)
    }
    if cut == 0, isFirst { cut = pause(in: letters[..<end], of: letters) }
    return String(letters[..<cut])
  }

  private static func isUndecided(_ letters: [Character], at: Int) -> Bool {
    if undecided.contains(letters[at]) { return true }
    // Between letters or behind one it is an apostrophe, and elsewhere it can open a quote.
    guard "'‘".contains(letters[at]) else { return false }
    return at == 0 || !(letters[at - 1].isLetter || letters[at - 1].isNumber)
  }

  /// Where a voice breathes. Beside a digit it may stand inside a number.
  private static func pause(in letters: ArraySlice<Character>, of line: [Character]) -> Int {
    var words = 1
    for (at, letter) in letters.enumerated() {
      if letter.isWhitespace { words += 1 }
      if letter.isNumber { return 0 }
      guard ",;:–".contains(letter), words >= fewestWords, at + 2 < line.count,
        line[at + 1].isWhitespace, !line[at + 2].isNumber
      else { continue }
      return at + 1
    }
    return 0
  }

  /// Without what nobody sees: it could stand between the digits of a number.
  private static func lines(_ markdown: String) -> [String] {
    let hidden: Set<Unicode.Scalar> = [
      "\u{AD}", "\u{200B}", "\u{200C}", "\u{200D}", "\u{200E}", "\u{200F}", "\u{2060}", "\u{FEFF}",
    ]
    var plain = String.UnicodeScalarView()
    for scalar in markdown.replacing("\r\n", with: "\n").unicodeScalars
    where !hidden.contains(scalar) && !(0xE000...0xE0FF).contains(scalar.value) {
      plain.append(scalar)
    }
    return String(plain).components(separatedBy: "\n")
  }

  // MARK: Blocks

  private struct Reader {
    private var lines: [String]
    private var said: [String] = []
    /// The sign that ends a quote which goes on into the next line.
    private var quoted: Character?
    private var isInList = false

    init(lines: [String]) { self.lines = lines }

    mutating func read() -> [String] {
      var at = 0
      var isAfterGap = true
      while at < lines.count {
        // Sentences that stand before the first cell were read while the line was written, so they are read here too.
        if isTable(at) {
          let words = PlainSpeech.ended(lines[at], isFirst: at == 0)
          if !words.isEmpty {
            lines.replaceSubrange(at...at, with: [words, String(lines[at].dropFirst(words.count))])
          }
        }
        let raw = lines[at]
        let line = raw.trimmingCharacters(in: .whitespaces)
        if line.isEmpty {
          (isAfterGap, quoted) = (true, nil)
          at += 1
          continue
        }
        defer { isAfterGap = false }
        if let block = Block(line) {
          said.append(block.notice)
          at = block.end(in: lines, from: at)
          quoted = nil
        } else if isTable(at) {
          said.append(PlainSpeech.table)
          while at < lines.count, lines[at].contains("|") { at += 1 }
          quoted = nil
        } else if line.hasPrefix(">") {
          said.append(PlainSpeech.quote)
          // The line after it belongs to the quote also without its sign.
          while at < lines.count, !lines[at].allSatisfy(\.isWhitespace) { at += 1 }
          quoted = nil
        } else if isAfterGap, !isInList, isIndented(raw) {
          said.append(PlainSpeech.code)
          while at < lines.count, isIndented(lines[at]) { at += 1 }
        } else {
          if PlainSpeech.isItem(line) {
            isInList = true
          } else if raw.first?.isWhitespace != true {
            isInList = false
          }
          if !isRule(line), !line.contains(/^\[[^\]]+\]:\s/) {
            let words = PlainSpeech.words(line, quoted: &quoted)
            said += PlainSpeech.split(words).map(PlainSpeech.spoken)
          }
          at += 1
        }
      }
      return said
    }

    /// With a sign at the beginning, or with the line of dashes under its first row.
    private func isTable(_ at: Int) -> Bool {
      let line = lines[at].trimmingCharacters(in: .whitespaces)
      guard line.contains("|") else { return false }
      if line.hasPrefix("|") || line.count(where: { $0 == "|" }) > 1 { return true }
      guard at + 1 < lines.count else { return false }
      let next = lines[at + 1]
      return next.contains("-") && next.contains("|") && next.allSatisfy { "|-: \t".contains($0) }
    }

    private func isIndented(_ line: String) -> Bool {
      line.hasPrefix("    ") || line.hasPrefix("\t")
    }

    private func isRule(_ line: String) -> Bool {
      line.count >= 3
        && ["-", "*", "_", "="].contains { mark in
          line.allSatisfy { String($0) == mark || $0 == " " }
        }
    }
  }

  /// Lines that belong together until a sign ends them.
  private struct Block {
    let notice: String
    private let ending: String
    private let endsInside: Bool

    init?(_ line: String) {
      let low = line.lowercased()
      if let mark = ["```", "~~~"].first(where: line.hasPrefix) {
        (notice, ending, endsInside) = (PlainSpeech.code, mark, false)
      } else if low.hasPrefix("<pre") {
        (notice, ending, endsInside) = (PlainSpeech.code, "</pre>", true)
      } else if low.hasPrefix("<table") {
        (notice, ending, endsInside) = (PlainSpeech.table, "</table>", true)
      } else if low.hasPrefix("<blockquote") {
        (notice, ending, endsInside) = (PlainSpeech.quote, "</blockquote>", true)
      } else {
        return nil
      }
    }

    /// The first line after it.
    func end(in lines: [String], from start: Int) -> Int {
      func ends(_ line: String) -> Bool {
        endsInside
          ? line.lowercased().contains(ending)
          : line.trimmingCharacters(in: .whitespaces).hasPrefix(ending)
      }
      let first = endsInside ? start : start + 1
      let last = lines.indices.dropFirst(first).first { ends(lines[$0]) }
      return last.map { $0 + 1 } ?? lines.count
    }
  }

  private static func isItem(_ line: String) -> Bool { line.contains(/^(?:[-*+•]|\d{1,3}[.)])\s/) }

  // MARK: One line

  /// Stands in a sentence for what is not read of it.
  private enum Mark {
    static let code: Character = "\u{E000}"
    static let quote: Character = "\u{E001}"
    static let address: Character = "\u{E002}"
  }

  private static func spoken(_ sentence: String) -> String {
    if sentence.contains(Mark.code) { return code }
    if sentence.contains(Mark.address) { return address }
    return sentence.contains(Mark.quote) ? quote : sentence
  }

  static func words(_ line: String, quoted: inout Character?) -> String {
    var line = line
    line.replace(/^#{1,6}\s+/, with: "")
    line.replace(/^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, with: "")
    line.replace(/(?i)<(code|kbd|samp|tt)\b[^>]*>.*?<\/\1>/, with: String(Mark.code))
    line.replace(/(`+)(?:.*?[^`])\1(?!`)/, with: String(Mark.code))
    // One that nobody closed goes to the end of the line.
    if let open = line.firstIndex(of: "`") { line = String(line[..<open]) + String(Mark.code) }
    line = links(line)
    line.replace(/<((?:https?:|mailto:)[^>\s]*|[^>\s@]+@[^>\s]+)>/, with: String(Mark.address))
    line.replace(/<\/?[A-Za-z][^>]*>/, with: "")
    line.replace(/\*\*|__|~~/, with: "")
    line.replace(/(^|[\s(“"])[*_](\S)/) { "\($0.output.1)\($0.output.2)" }
    line.replace(/(\S)[*_](?=$|[\s.,;:!?)”"])/) { String($0.output.1) }
    line = withoutQuotes(line, &quoted)
    return withoutNumbers(withoutAddresses(line)).trimmingCharacters(in: .whitespaces)
  }

  /// A link is its words, however many parentheses its address has. A picture is what it is called.
  private static func links(_ line: String) -> String {
    let letters = Array(line)
    func closing(_ open: Character, _ close: Character, from start: Int) -> Int? {
      var depth = 0
      for at in start..<letters.count {
        if letters[at] == open { depth += 1 }
        if letters[at] == close { depth -= 1 }
        if depth == 0 { return at }
      }
      return nil
    }
    var out = ""
    var at = 0
    while at < letters.count {
      let isPicture = letters[at] == "!" && at + 1 < letters.count && letters[at + 1] == "["
      let open = isPicture ? at + 1 : at
      guard letters[open] == "[", let end = closing("[", "]", from: open), end + 1 < letters.count,
        "([".contains(letters[end + 1])
      else {
        out.append(letters[at])
        at += 1
        continue
      }
      let isRound = letters[end + 1] == "("
      let last = closing(isRound ? "(" : "[", isRound ? ")" : "]", from: end + 1)
      let words = String(letters[(open + 1)..<end])
      out += words.isEmpty ? (isPicture ? "A picture" : String(Mark.address)) : links(words)
      // An address that nobody closed goes to the end of the line.
      at = last.map { $0 + 1 } ?? letters.count
    }
    return out
  }

  private static let quotes: [Character: Character] = [
    "“": "”", "„": "“", "«": "»", "»": "«", "‹": "›", "「": "」", "『": "』", "\"": "\"", "”": "”",
    "‘": "’", "'": "'",
  ]

  /// Quoted words are somebody else's. A quote can go on over several lines of a paragraph.
  private static func withoutQuotes(_ line: String, _ quoted: inout Character?) -> String {
    let letters = Array(line)
    var out = quoted == nil ? "" : String(Mark.quote)
    func isEdge(_ at: Int) -> Bool {
      !letters.indices.contains(at) || !(letters[at].isLetter || letters[at].isNumber)
    }
    func ends(_ at: Int, _ close: Character) -> Bool {
      let isEnd = letters[at] == close || (close == "“" && letters[at] == "”")
      // Between two letters it is an apostrophe.
      return isEnd && (!"’'".contains(close) || isEdge(at + 1))
    }
    for (at, letter) in letters.enumerated() {
      if let close = quoted {
        if ends(at, close) { quoted = nil }
        continue
      }
      guard let close = quotes[letter], isEdge(at - 1) || "“„«‹「『".contains(letter) else {
        out.append(letter)
        continue
      }
      let isSingle = "‘'".contains(letter)
      if isSingle, !letters.indices.dropFirst(at + 1).contains(where: { ends($0, close) }) {
        out.append(letter)
        continue
      }
      quoted = close
      out.append(Mark.quote)
    }
    return out
  }

  private static func withoutAddresses(_ line: String) -> String {
    var line = line
    let mark = String(Mark.address)
    line.replace(/(?i)\b[a-z][a-z0-9+.\-]*:\/\/\S+/, with: mark)
    line.replace(/(?i)\b(?:mailto|tel|sms):\S+/, with: mark)
    line.replace(/[^\s@<>(),;]+@[^\s@<>(),;]+\.[^\s@<>(),;]+/, with: mark)
    // "example.com/a", and a path of files.
    line.replace(
      /\b[\p{L}\d\-]*\p{L}[\p{L}\d\-]*(?:\.[\p{L}\d\-]+)*\.\p{Ll}{2,}\b(?:[:\/]\S*)?/, with: mark)
    line.replace(/(^|[\s(])(?:~|\.{1,2})?\/[^\s\/]+\/\S*/) { "\($0.output.1)\(mark)" }
    return line
  }

  // MARK: Numbers

  /// Four digits or more, also with one sign between them, and words that are half letters and half digits. A time of
  /// day is read.
  private static func withoutNumbers(_ line: String) -> String {
    var line = line
    let mark = String(Mark.code)
    line.replace(/\d+(?::\d+){3,}/, with: mark)
    line.replace(/(?:\d[,;] ){3,}\d/, with: mark)
    // The digits of a time wait elsewhere, so that none beside it is counted to them.
    line.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/) { time in
      String(time.output.map { $0 == ":" ? $0 : Self.aside($0) })
    }
    line.replace(/\d(?:[ \u{A0}\u{202F}.,'’·_\/\-–]?\d){3,}/, with: mark)
    line = pieces(line).map { isCode($0) ? mark : $0 }.joined()
    return String(line.map(back))
  }

  private static func aside(_ digit: Character) -> Character {
    guard let value = digit.wholeNumberValue, let scalar = Unicode.Scalar(0xE010 + UInt32(value))
    else { return digit }
    return Character(scalar)
  }
  private static func back(_ letter: Character) -> Character {
    guard let value = letter.unicodeScalars.first?.value, (0xE010...0xE019).contains(value) else {
      return letter
    }
    return Character(String(value - 0xE010))
  }

  /// Words, and what stands between them, in turn.
  private static func pieces(_ line: String) -> [String] {
    var all: [String] = []
    var wasWord: Bool?
    for letter in line {
      let isWord = letter.isLetter || letter.isNumber || letter == "-"
      if isWord == wasWord { all[all.count - 1].append(letter) } else { all.append(String(letter)) }
      wasWord = isWord
    }
    return all
  }

  private static func isCode(_ word: String) -> Bool {
    let parts = word.split(separator: "-")
    let letters = parts.joined()
    let digits = letters.count(where: \.isNumber)
    guard digits > 0, digits < letters.count, letters.count >= 5 else { return false }
    func isMixed(_ part: Substring) -> Bool {
      // "100km" and "2nd" are a number and its word.
      part.contains(where: \.isNumber) && part.contains(where: \.isLetter)
        && !part.drop(while: \.isNumber).allSatisfy(\.isLetter)
    }
    if parts.contains(where: isMixed) { return true }
    return parts.count > 1 && digits >= 3 && !letters.contains(where: \.isLowercase)
  }

  // MARK: Sentences

  /// After these a full stop ends nothing.
  private static let short: Set<String> = [
    "mr", "mrs", "ms", "dr", "prof", "st", "vs", "etc", "eg", "ie", "approx", "inc", "ltd",
  ]

  static func split(_ line: String) -> [String] {
    var all: [String] = []
    var now = ""
    let letters = Array(line)
    for (at, letter) in letters.enumerated() {
      now.append(letter)
      guard endsHere(now, before: letters[(at + 1)...]) else { continue }
      all.append(now)
      now = ""
    }
    all.append(now)
    return all.map { $0.trimmingCharacters(in: .whitespaces) }
      .filter {
        $0.contains {
          $0.isLetter || $0.isNumber || [Mark.code, Mark.quote, Mark.address].contains($0)
        }
      }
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
}

extension StringProtocol {
  fileprivate func trimmingSuffix(while matches: (Character) -> Bool) -> SubSequence {
    var end = endIndex
    while end > startIndex, matches(self[index(before: end)]) { end = index(before: end) }
    return self[..<end]
  }
}
