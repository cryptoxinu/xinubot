import Foundation
import XinuProtocol

/// The text of a new bot that gets signed, cut into what it says. It is read out of that very text, so nothing that is
/// shown of the bot can be anything else than what is signed.
public struct NewBotText: Equatable, Sendable {
  public let slug: Slug
  public let name: String
  public let spaces: [Slug]
  /// What it may ask to use.
  public let tools: [String]
  /// What it is told to be: its whole `SOUL.md`.
  public let job: String
  /// What it is, in one line.
  public private(set) var role: String?
  /// The names of its routines.
  public let routines: [String]
  public private(set) var shape: String?
  public private(set) var colour: String?
  public private(set) var picture: Sha256?
  /// What else its folder holds, such as notes from somebody else. Whoever shows the bot shows all of it.
  public let brings: [Brought]
  /// Lines of its own settings that nothing above tells.
  public private(set) var settings: [String] = []

  public struct Brought: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case memory, note, skill, file }

    public let kind: Kind
    /// The space of a memory, the name of a note or of a skill, and the place of any other file.
    public let name: String
    public let text: String
  }

  /// Cheap, for a list. Only `init` says that the text is whole.
  public static func begins(_ text: String) -> Bool { text.hasPrefix(first) }

  /// Nil for any other text, and for one that is too long to stand in the change itself.
  public init?(_ text: String) {
    // By scalars: for a `Character` a line that ends in a carriage return would go on.
    let lines = text.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false)
      .map { String(Substring($0)) }
    guard lines.count > 4, let slug = Self.rest(lines[0], after: Self.first),
      let name = Self.rest(lines[1], after: "Its name: "),
      let spaces = Self.list(lines[2], "\(slug).spaces"),
      let tools = Self.list(lines[3], "\(slug).tools.allow"), lines[4].isEmpty,
      let files = Self.files(lines[5...])
    else { return nil }
    (self.slug, self.name, self.spaces, self.tools) = (slug, name, spaces, tools)
    let root = "bots/\(slug)/"
    guard files.count(where: { $0.path == root + "BOT.yaml" }) == 1 else { return nil }
    var job = ""
    var routines: [String] = []
    var brings: [Brought] = []
    for file in files {
      let path = Self.rest(file.path, after: root) ?? file.path
      let parts = path.split(separator: "/")
      switch String(parts.first ?? "") {
      case "BOT.yaml" where file.path == root + "BOT.yaml":
        guard let look = Self.look(file.lines) else { return nil }
        (shape, colour, picture) = look
        let known = Self.known(name: name, spaces: spaces, tools: tools)
        (role, settings) = Self.untold(file.lines, known)
      case "SOUL.md" where parts.count == 1: job = file.lines.joined(separator: "\n")
      case "memory" where file.lines.isEmpty: break
      case "automations" where parts.count == 3 && parts[2] == "automation.json":
        routines.append(String(parts[1]))
      default: brings.append(Self.brought(parts, file))
      }
    }
    (self.job, self.routines, self.brings) = (job, routines, brings)
  }

  private static let skillFile = ProposalKind.skill.rawValue.uppercased() + ".md"

  private static func brought(_ parts: [Substring], _ file: File) -> Brought {
    let (kind, name): (Brought.Kind, String) =
      switch (parts.first, parts.count) {
      case ("memory", 3) where parts[2] == "MEMORY.md": (.memory, String(parts[1]))
      case ("notes", 2) where parts[1].hasSuffix(".md"): (.note, String(parts[1].dropLast(3)))
      case ("skills", 3) where parts[2] == skillFile: (.skill, String(parts[1]))
      default: (.file, parts.joined(separator: "/"))
      }
    return Brought(kind: kind, name: name, text: file.lines.joined(separator: "\n"))
  }

  /// What stands in `BOT.yaml` and is told elsewhere, line by line.
  private static func known(name: String, spaces: [String], tools: [String]) -> Set<String> {
    let lists = spaces.map { "spaces|  - \($0)" } + tools.map { "tools|    - \($0)" }
    return Set(
      ["name|name: \(name)", "spaces|spaces:", "tools|tools:", "tools|  allow:", "look|look:"]
        + (tools.isEmpty ? ["tools|  allow: []"] : []) + lists)
  }

  /// Its role, and each line that no word of ours tells. A line that is not exactly as expected is one of those.
  private static func untold(_ lines: [String], _ known: Set<String>) -> (String?, [String]) {
    var (head, role, others) = ("", [String](), [String]())
    for line in lines where !line.isEmpty {
      if !line.hasPrefix(" ") { head = String(line.prefix { $0 != ":" }) }
      if head == "role" {
        let words = rest(line, after: "role:") ?? line
        role.append(words.trimmingCharacters(in: .whitespaces))
      } else if known.contains("\(head)|\(line)")
        || head == "look"
          && (line.hasPrefix("  shape: ") || line.hasPrefix("  colour: ")
            || line.hasPrefix("  picture: "))
      {
        continue
      } else {
        others.append(line)
      }
    }
    // A long line is folded, and begins with a sign for that.
    if let first = role.first, [">-", ">", ""].contains(first) { role.removeFirst() }
    return (role.isEmpty ? nil : role.joined(separator: " "), others)
  }

  private struct File {
    let path: String
    let lines: [String]
  }

  private static let first = "A new bot: "
  private static let noEnd = "\\ No newline at end of file"

  private static func rest(_ line: String, after start: String) -> String? {
    line.hasPrefix(start) ? String(line.dropFirst(start.count)) : nil
  }

  /// `bot_permission <key>: not set -> <list>`, as `itemLine` of the daemon writes it.
  private static func list(_ line: String, _ key: String) -> [String]? {
    let loosens = " (loosens)"
    guard let value = rest(line, after: "bot_permission \(key): not set -> ") else { return nil }
    let json = value.hasSuffix(loosens) ? String(value.dropLast(loosens.count)) : value
    return try? JSONDecoder().decode([String].self, from: Data(json.utf8))
  }

  /// Lines are counted and not guessed at, as in `folder-text.ts`. Nil when anything is left over.
  private static func files(_ lines: ArraySlice<String>) -> [File]? {
    var files: [File] = []
    var left = lines
    while left.first == "--- /dev/null" {
      guard let path = left.dropFirst().first.flatMap({ rest($0, after: "+++ ") }) else {
        return nil
      }
      left = left.dropFirst(2)
      guard let head = left.first, let count = count(head) else {
        files.append(File(path: path, lines: []))
        continue
      }
      let body = left.dropFirst().prefix(count)
      guard body.count == count, body.allSatisfy({ $0.hasPrefix("+") }) else { return nil }
      files.append(File(path: path, lines: body.map { String($0.dropFirst()) }))
      left = left.dropFirst(1 + count)
      if left.first == noEnd { left = left.dropFirst() }
    }
    return left.allSatisfy(\.isEmpty) && !files.isEmpty ? files : nil
  }

  private static func count(_ line: String) -> Int? {
    guard let rest = rest(line, after: "@@ -0,0 +1,"), rest.hasSuffix(" @@") else { return nil }
    return Int(rest.dropLast(3))
  }

  private static func look(_ lines: [String]) -> (String?, String?, Sha256?)? {
    let heads = lines.indices.filter { lines[$0].hasPrefix("look:") }
    guard let head = heads.first else { return (nil, nil, nil) }
    guard heads.count == 1, lines[head] == "look:" else { return nil }
    let fields = lines.dropFirst(head + 1).prefix { $0.isEmpty || $0.hasPrefix(" ") }
    func value(_ name: String) -> String? {
      fields.lazy.compactMap { rest($0, after: "  \(name): ") }.first
    }
    var picture: Sha256?
    for line in fields where line.hasPrefix("  picture:") {
      guard picture == nil, var digest = rest(line, after: "  picture: ") else { return nil }
      if digest.first == digest.last, digest.first == "'" || digest.first == "\"" {
        digest = String(digest.dropFirst().dropLast())
      }
      guard digest.wholeMatch(of: /[a-f0-9]{64}/) != nil else { return nil }
      picture = digest
    }
    return (value("shape"), value("colour"), picture)
  }
}
