import Foundation

/// Reads Markdown into blocks. Pictures, HTML and previews are left out by design: a picture address would tell a
/// stranger's server that the owner reads this.
public enum Markdown {
  public enum Block: Equatable, Sendable {
    case paragraph(String)
    case heading(Int, String)
    case item(level: Int, marker: Marker, String)
    case code(String)
    case quote(String)
    case table([[String]])
    case rule
  }

  public enum Marker: Equatable, Sendable {
    case bullet
    case number(Int)
    case box(Bool)
  }

  public static func blocks(_ text: String) -> [Block] {
    var reader = Reader()
    for line in text.split(separator: "\n", omittingEmptySubsequences: false) { reader.take(line) }
    reader.end()
    return reader.blocks
  }

  private struct Reader {
    var blocks: [Block] = []
    private var open: [String] = []
    private var kind = Kind.text
    private var fence = ""

    private enum Kind { case text, code, quote, table, item }

    mutating func take(_ raw: Substring) {
      let line = raw.trimmingCharacters(in: .whitespaces)
      if kind == .code {
        if line.hasPrefix(fence), line.allSatisfy({ $0 == fence.first }) {
          end()
        } else {
          open.append(String(raw))
        }
        return
      }
      if line.hasPrefix("```") || line.hasPrefix("~~~") {
        end()
        kind = .code
        fence = String(line.prefix { $0 == line.first })
        return
      }
      if line.isEmpty { return end() }
      if line.hasPrefix("|") { return add(line, as: .table) }
      if line.hasPrefix(">") {
        return add(line.dropFirst().trimmingCharacters(in: .whitespaces), as: .quote)
      }
      if let heading = heading(line) { return whole(heading) }
      if isRule(line) { return whole(.rule) }
      if let item = item(raw, line) {
        end()
        kind = .item
        blocks.append(item)
        return
      }
      // A line below an item with a deeper start belongs to it.
      if kind == .item, raw.first == " " || raw.first == "\t",
        case .item(let level, let marker, let text)? = blocks.last
      {
        blocks[blocks.count - 1] = .item(level: level, marker: marker, text + "\n" + line)
        return
      }
      add(line, as: .text)
    }

    private mutating func add(_ line: String, as next: Kind) {
      if kind != next { end() }
      kind = next
      open.append(line)
    }

    private mutating func whole(_ block: Block) {
      end()
      blocks.append(block)
    }

    mutating func end() {
      defer {
        open = []
        kind = .text
      }
      switch kind {
      case .code: blocks.append(.code(open.joined(separator: "\n")))
      case .item: break
      case _ where open.isEmpty: break
      case .text: blocks.append(.paragraph(open.joined(separator: "\n")))
      case .quote: blocks.append(.quote(open.joined(separator: "\n")))
      case .table: blocks.append(.table(rows(open)))
      }
    }

    private func heading(_ line: String) -> Block? {
      let level = line.prefix { $0 == "#" }.count
      guard (1...6).contains(level), line.dropFirst(level).first == " " else { return nil }
      return .heading(level, line.dropFirst(level).trimmingCharacters(in: .whitespaces))
    }

    private func isRule(_ line: String) -> Bool {
      let signs = line.filter { $0 != " " }
      return signs.count >= 3
        && ["-", "*", "_"].contains { sign in signs.allSatisfy { $0 == sign } }
    }

    private func item(_ raw: Substring, _ line: String) -> Block? {
      let indent = raw.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
      let level = min(indent / 2, 4)
      if let first = line.first, "-*+".contains(first), line.dropFirst().first == " " {
        let text = line.dropFirst(2).trimmingCharacters(in: .whitespaces)
        for (sign, done) in [("[ ] ", false), ("[x] ", true), ("[X] ", true)]
        where text.hasPrefix(sign) {
          return .item(level: level, marker: .box(done), String(text.dropFirst(sign.count)))
        }
        return .item(level: level, marker: .bullet, text)
      }
      let digits = line.prefix { $0.isASCII && $0.isNumber }
      let rest = line.dropFirst(digits.count)
      guard (1...9).contains(digits.count), rest.hasPrefix(". ") || rest.hasPrefix(") "),
        let number = Int(digits)
      else { return nil }
      return .item(
        level: level, marker: .number(number),
        rest.dropFirst(2).trimmingCharacters(in: .whitespaces))
    }

    private func rows(_ lines: [String]) -> [[String]] {
      lines.map { line in
        var cells: [String] = [""]
        var escaped = false
        for character in line.dropFirst() {
          if character == "|", !escaped {
            cells.append("")
          } else if character != "\\" || escaped {
            cells[cells.count - 1].append(character)
          }
          escaped = character == "\\" && !escaped
        }
        if cells.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { cells.removeLast() }
        return cells.map { $0.trimmingCharacters(in: .whitespaces) }
      }
      .filter { row in !row.allSatisfy { !$0.isEmpty && $0.allSatisfy { "-: ".contains($0) } } }
    }
  }

  /// Bold, italic, code and links of one block. A picture becomes its words, HTML stays as typed, and a link to
  /// anything but a page is plain text.
  public static func inline(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(
      allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace,
      failurePolicy: .returnPartiallyParsedIfPossible)
    var result = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
    for run in result.runs {
      if run.imageURL != nil { result[run.range].imageURL = nil }
      if let link = run.link, !WebLink.isAllowed(link) { result[run.range].link = nil }
    }
    return result
  }
}
