import Foundation
import XinuProtocol
import XinuSigning
import XinuSync

/// The text of a change of the rules, cut into its items. Every line of it stands in one of the parts or among the
/// notes, so a sheet that shows all of them shows all that gets signed.
struct ChangeText: Equatable {
  struct Part: Equatable, Identifiable {
    let item: PolicyNow.Item
    /// Nil when nothing was signed of it before.
    let before: JSONValue?
    /// What the daemon says of it, one fact a line. Some of the words can be those of a stranger.
    var lines: [String]
    var id: String { item.key }
  }

  private(set) var parts: [Part] = []
  /// What the daemon says about the whole, such as odd characters in it.
  private(set) var notes: [String] = []

  /// Nil unless this is the text of that digest and it says of each item exactly what the item holds.
  init?(_ change: PolicyNow.Change, digest: Sha256) {
    guard change.says(digest), let items = change.items else { return nil }
    var left = items[...]
    for line in change.diff.components(separatedBy: "\n") {
      if line.hasPrefix(Self.further), let last = parts.indices.last {
        parts[last].lines.append(String(line.dropFirst(Self.further.count)))
      } else if let item = left.first, let before = Self.before(in: line, of: item) {
        parts.append(Part(item: item, before: before.value, lines: []))
        left.removeFirst()
      } else {
        notes.append(line)
      }
    }
    guard left.isEmpty else { return nil }
  }

  private static let further = "  "
  private static let loosens = " (loosens)"
  private static let nothing = "not set"

  /// `<kind> <key>: <before> -> <after>`, as `itemLine` of the daemon writes it.
  private static func before(in line: String, of item: PolicyNow.Item) -> (value: JSONValue?, Void)?
  {
    guard let value = try? canonicalJson(item.value) else { return nil }
    let start = "\(item.kind) \(item.key): "
    let end = " -> \(item.value == .null ? nothing : value)"
    let whole = line.hasSuffix(loosens) ? String(line.dropLast(loosens.count)) : line
    for line in [whole, line] where line.hasPrefix(start) && line.hasSuffix(end) {
      guard line.count >= start.count + end.count else { continue }
      let before = String(line.dropFirst(start.count).dropLast(end.count))
      if before == nothing { return (nil, ()) }
      guard let value = try? JSONDecoder().decode(JSONValue.self, from: Data(before.utf8)) else {
        return nil
      }
      return (value, ())
    }
    return nil
  }
}

/// A connector or one of its tools, by the key of its rule: `mcp:<server>` or `mcp:<server>:<tool>`.
struct ConnectorKey: Equatable {
  let server: String
  let tool: String?

  init?(_ item: PolicyNow.Item) {
    guard item.kind == "thing_setting" else { return nil }
    self.init(item.key)
  }

  init?(_ key: String) {
    let parts = key.split(separator: ":", maxSplits: 2).map(String.init)
    guard parts.count >= 2, parts[0] == "mcp" else { return nil }
    (server, tool) = (parts[1], parts.count == 3 ? parts[2] : nil)
  }

  var key: String { "mcp:\(server)" + (tool.map { ":\($0)" } ?? "") }
}

/// What the owner signs of one tool. A field that this version does not know stays as it is.
struct ToolRule: Equatable {
  private(set) var fields: JSONObject

  init?(_ value: JSONValue?) {
    guard case .object(let fields)? = value, fields["toolDigest"] != nil else { return nil }
    self.fields = fields
  }

  enum Setting: String {
    case off = "block"
    case asks = "always_ask"
    case free = "allow"
  }

  var value: JSONValue { .object(fields) }
  var digest: String { text("toolDigest") }
  var description: String { text("description") }
  /// The words with which a bot finds it.
  var line: String {
    get { text("localSummary") }
    set {
      let plain = String(newValue.unicodeScalars.filter(Self.isPlain).map(Character.init))
      fields["localSummary"] = .string(String(plain.prefix(Self.longestLine)))
    }
  }
  /// Nil: the rules of the bot decide, as for the tools of Xinu Bot itself.
  var setting: Setting? {
    get { Setting(rawValue: text("setting")) }
    set { fields["setting"] = newValue.map { .string($0.rawValue) } }
  }
  var onlyReads: Bool {
    get { fields["effect"] == .string("read") }
    set {
      fields["effect"] = newValue ? .string("read") : nil
      // Nothing that acts can be set free.
      if !newValue, setting == .free { setting = nil }
    }
  }
  var readsPrivate: Bool {
    get { fields["readsPrivate"] != .bool(false) }
    set { fields["readsPrivate"] = .bool(newValue) }
  }
  var hasLine: Bool { !line.trimmingCharacters(in: .whitespaces).isEmpty }

  static let longestLine = 100
  private static func isPlain(_ sign: Unicode.Scalar) -> Bool {
    sign == " " || sign.properties.isAlphabetic || sign.properties.numericType != nil
  }
  private func text(_ name: String) -> String {
    if case .string(let text)? = fields[name] { text } else { "" }
  }
}
