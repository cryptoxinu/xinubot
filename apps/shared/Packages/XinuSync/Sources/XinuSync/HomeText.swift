import Foundation
import XinuProtocol

/// A text with plain data at its head, between two lines of dashes.
public struct HeadedText: Sendable, Equatable {
  /// Nil when it has none.
  public var head: String?
  public var body: String

  public init(_ text: String) {
    let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
    guard lines.first == Self.line, let end = lines.dropFirst().firstIndex(of: Self.line) else {
      body = text
      return
    }
    head = lines[1..<end].map { $0 + "\n" }.joined()
    body = lines[(end + 1)...].joined(separator: "\n")
  }

  public init(head: String, body: String) {
    self.head = head
    self.body = body
  }

  public var text: String { head.map { "---\n\($0)---\n\(body)" } ?? body }

  private static let line: Substring = "---"
}

/// Changes one value in a file of plain data and leaves every other line as it is, with the owner's own remarks. The
/// daemon reads such files and gives their values; this only writes them.
public enum PlainData {
  /// `values` is what the file says now. A nil value takes the name away.
  public static func with(
    _ path: [String], _ value: JSONValue?, in text: String, values: JSONObject
  ) -> String {
    var lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    // What follows the last line break is no line.
    if lines.last?.isEmpty == true { lines.removeLast() }
    lines = with(path[...], value, in: lines, indent: 0, values: values)
    return lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n"
  }

  /// The same change in the values themselves.
  public static func with(
    _ path: [String], _ value: JSONValue?, in values: JSONObject
  ) -> JSONObject { set(path[...], value, in: values) }

  private static func with(
    _ path: ArraySlice<String>, _ value: JSONValue?, in lines: [String], indent: Int,
    values: JSONObject
  ) -> [String] {
    guard let name = path.first else { return lines }
    let block = block(of: name, in: lines, indent: indent)
    var lines = lines
    let rest = path.dropFirst()
    guard rest.isEmpty else {
      var inner: JSONObject = [:]
      if case .object(let fields)? = values[name] { inner = fields }
      // The names below it stand on lines of their own, so only one of them changes.
      if let block, let first = block.dropFirst().first(where: { isContent(lines[$0]) }),
        opensBlock(lines[block.lowerBound]),
        depth(lines[first]) > indent,
        !lines[first].hasPrefix(Self.spaces(depth(lines[first])) + "-")
      {
        let below = Array(lines[(block.lowerBound + 1)..<block.upperBound])
        let now = with(rest, value, in: below, indent: depth(lines[first]), values: inner)
        // A name with nothing below it would say something else than no name.
        let isEmpty = !now.contains(where: isContent)
        lines.replaceSubrange(block, with: isEmpty ? [] : [lines[block.lowerBound]] + now)
        return lines
      }
      return with(
        [name], .object(set(rest, value, in: inner)), in: lines, indent: indent, values: values)
    }
    let new = value.map { written(name, $0, indent: indent) } ?? []
    if let block { lines.replaceSubrange(block, with: new) } else { lines += new }
    return lines
  }

  private static func set(
    _ path: ArraySlice<String>, _ value: JSONValue?, in object: JSONObject
  ) -> JSONObject {
    guard let name = path.first else { return object }
    var object = object
    if path.count == 1 {
      object[name] = value
    } else {
      var inner: JSONObject = [:]
      if case .object(let fields)? = object[name] { inner = fields }
      object[name] = .object(set(path.dropFirst(), value, in: inner))
    }
    return object
  }

  // MARK: Reading the lines

  private static func depth(_ line: String) -> Int { line.prefix { $0 == " " }.count }
  private static func spaces(_ count: Int) -> String { String(repeating: " ", count: count) }

  private static func isContent(_ line: String) -> Bool {
    let words = line.trimmingCharacters(in: .whitespaces)
    return !words.isEmpty && !words.hasPrefix("#")
  }

  /// A remark after the colon still leaves the fields on their own lines.
  private static func opensBlock(_ line: String) -> Bool {
    guard let colon = line.firstIndex(of: ":") else { return false }
    return !isContent(String(line[line.index(after: colon)...]))
  }

  /// The line of a name and all that belongs to it. Remarks and empty lines after it belong to what follows.
  private static func block(of name: String, in lines: [String], indent: Int) -> Range<Int>? {
    let before = spaces(indent)
    let starts = [name, "\"\(name)\"", "'\(name)'"].map { before + $0 }
    guard
      let first = lines.firstIndex(where: { line in
        starts.contains { key in
          line.hasPrefix(key)
            && line.dropFirst(key.count).prefixMatch(of: /[ \t]*:([ \t]|$)/) != nil
        }
      })
    else { return nil }
    var end = first + 1
    var last = end
    while end < lines.count {
      let line = lines[end]
      if isContent(line) {
        // The items of a list may stand as far left as its name.
        guard depth(line) > indent || line.hasPrefix(before + "- ") || line == before + "-" else {
          break
        }
        last = end + 1
      }
      end += 1
    }
    return first..<last
  }

  // MARK: Writing

  private static func written(_ name: String, _ value: JSONValue, indent: Int) -> [String] {
    let start = "\(spaces(indent))\(named(name)):"
    switch value {
    case .object(let fields) where !fields.isEmpty:
      return [start]
        + ordered(fields).flatMap { written($0.key, $0.value, indent: indent + step) }
    case .array(let items) where items.contains { if case .object = $0 { true } else { false } }:
      return [start] + items.flatMap { item($0, indent: indent + step) }
    default: return ["\(start) \(plain(value))"]
    }
  }

  private static func item(_ value: JSONValue, indent: Int) -> [String] {
    // What holds only words stands on one line.
    guard case .object(let fields) = value, fields.values.contains(where: isGroup) else {
      return ["\(spaces(indent))- \(plain(value))"]
    }
    var lines = ordered(fields).flatMap { written($0.key, $0.value, indent: indent + step) }
    // The dash takes the place of the space before the first name.
    lines[0] = "\(spaces(indent))- \(lines[0].dropFirst(indent + step))"
    return lines
  }

  private static func isGroup(_ value: JSONValue) -> Bool {
    switch value {
    case .array, .object: true
    default: false
    }
  }

  private static let step = 2
  /// What names a thing comes first, so that a file reads well.
  private static let first = ["slug", "name", "space", "channel", "audience", "voice"]

  private static func ordered(_ fields: JSONObject) -> [(key: String, value: JSONValue)] {
    fields.sorted {
      let (a, b) = (first.firstIndex(of: $0.key), first.firstIndex(of: $1.key))
      return (a ?? first.count, $0.key) < (b ?? first.count, $1.key)
    }
  }

  private static func named(_ name: String) -> String { word(name) }

  /// As people write such a file by hand: words without quotes where nothing can be misread.
  private static func plain(_ value: JSONValue) -> String {
    switch value {
    case .string(let text): word(text)
    case .array(let items): "[\(items.map(plain).joined(separator: ", "))]"
    case .object(let fields) where !fields.isEmpty:
      "{ \(ordered(fields).map { "\(word($0.key)): \(plain($0.value))" }.joined(separator: ", ")) }"
    default: json(value)
    }
  }

  private static func word(_ text: String) -> String {
    let isWord =
      text.first.map { $0.isASCII && $0.isLetter } == true && text.last != " "
      && text.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "_- ".contains($0)) }
    if isWord, !["true", "false", "null"].contains(text.lowercased()) { return text }
    let isSimple = text.unicodeScalars.allSatisfy {
      $0 != "'" && $0 != "\u{FEFF}" && !$0.properties.isWhitespace || $0 == " "
    }
    // Everything else as JSON, which is YAML too.
    return isSimple && !text.unicodeScalars.contains { $0.properties.generalCategory == .control }
      ? "'\(text)'" : json(.string(text))
  }

  private static func json(_ value: JSONValue) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
    guard let data = try? encoder.encode(value) else { return "null" }
    return String(decoding: data, as: UTF8.self)
  }
}
