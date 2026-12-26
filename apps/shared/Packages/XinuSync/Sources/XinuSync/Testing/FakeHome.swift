#if DEBUG
  import Foundation
  import XinuProtocol

  /// The owner's files, as `daemon/src/gateway/routes/home.ts` answers for them. Of plain data it reads only what stands
  /// on one line as JSON or as a bare word, which is how the invented files are written.
  public struct FakeHome: Sendable {
    struct Change: Sendable {
      let commit: String
      let at: Millis
      let verb: String
      let actor: String
      let path: String
      let before: String?
      let after: String?
    }

    public private(set) var files: [String: String] = [:]
    private(set) var changes: [Change] = []
    /// The commit of the last change of each file. Not there for one that ships.
    private(set) var commits: [String: String] = [:]
    /// Files whose change gives a bot more, so that a part of it waits for a signature.
    public var needsSignature: Set<String> = []

    public init() {}

    /// One that ships and that nobody has changed.
    public mutating func ship(_ path: String, _ text: String) { files[path] = text }

    @discardableResult
    public mutating func write(
      _ path: String, _ text: String?, at: Millis, by actor: String = "owner:dev",
      verb: String = "edit"
    ) -> String {
      let commit = "c\(changes.count + 1)"
      changes.append(
        Change(
          commit: commit, at: at, verb: verb, actor: actor, path: path, before: files[path],
          after: text))
      files[path] = text
      commits[path] = commit
      return commit
    }

    static func diff(_ path: String, _ before: String?, _ after: String?) -> String {
      let lines = { (text: String?) in
        (text ?? "").split(separator: "\n").map(String.init)
      }
      let (old, new) = (lines(before), lines(after))
      let change = new.difference(from: old)
      let gone = Set(change.removals.map { if case .remove(let at, _, _) = $0 { at } else { 0 } })
      let came = Set(change.insertions.map { if case .insert(let at, _, _) = $0 { at } else { 0 } })
      return
        (["--- \(path)", "+++ \(path)", "@@ -1,\(old.count) +1,\(new.count) @@"]
        + old.enumerated().filter { gone.contains($0.offset) }.map { "-" + $0.element }
        + new.enumerated().map { (came.contains($0.offset) ? "+" : " ") + $0.element })
        .joined(separator: "\n") + "\n"
    }

    private static let caps = [
      "PROFILE.md": 1500, "STANDING.md": 1000, "SOUL.md": 2000, "MEMORY.md": 2200, "CARD.md": 1500,
    ]

    func file(_ path: String) -> HomeFile? {
      if let text = files[path] {
        let head = path.hasSuffix(".yaml") ? text : HeadedText(text).head
        return HomeFile(
          path: path, text: text, commit: commits[path] ?? "", data: head.map(Self.data),
          cap: path.split(separator: "/").last.flatMap { Self.caps[String($0)] })
      }
      let below = files.keys.filter { $0.hasPrefix(path + "/") }.sorted()
      guard !below.isEmpty else { return nil }
      return HomeFile(
        path: path, text: "", commit: "",
        files: below.map { HomeEntry(path: $0, commit: commits[$0] ?? "") })
    }

    // MARK: Plain data

    static func data(_ text: String) -> JSONValue {
      var lines = text.split(separator: "\n").map(String.init).filter {
        !$0.trimmingCharacters(in: .whitespaces).hasPrefix("#")
      }[...]
      return .object(fields(&lines, indent: 0))
    }

    private static func depth(_ line: String) -> Int { line.prefix { $0 == " " }.count }

    private static func fields(_ lines: inout ArraySlice<String>, indent: Int) -> JSONObject {
      var fields: JSONObject = [:]
      while let line = lines.first, depth(line) == indent, let colon = line.firstIndex(of: ":") {
        lines.removeFirst()
        let name = line[..<colon].trimmingCharacters(in: CharacterSet(charactersIn: " \""))
        let rest = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        if !rest.isEmpty {
          fields[name] = word(rest)
        } else if let next = lines.first, depth(next) > indent {
          fields[name] =
            next.dropFirst(depth(next)).hasPrefix("- ")
            ? .array(items(&lines, indent: depth(next)))
            : .object(self.fields(&lines, indent: depth(next)))
        }
      }
      return fields
    }

    private static func items(_ lines: inout ArraySlice<String>, indent: Int) -> [JSONValue] {
      var items: [JSONValue] = []
      while let line = lines.first, depth(line) == indent, line.dropFirst(indent).hasPrefix("- ") {
        let rest = String(line.dropFirst(indent + 2))
        guard rest.first.map({ !"\"'{[".contains($0) }) == true, rest.contains(": ") else {
          lines.removeFirst()
          items.append(word(rest))
          continue
        }
        lines[lines.startIndex] = String(repeating: " ", count: indent + 2) + rest
        items.append(.object(fields(&lines, indent: indent + 2)))
      }
      return items
    }

    /// JSON, a list or a group on one line without commas in its words, or a word.
    private static func word(_ text: String) -> JSONValue {
      if let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) {
        return value
      }
      let inner = text.dropFirst().dropLast().trimmingCharacters(in: .whitespaces)
      let parts = inner.isEmpty ? [] : inner.components(separatedBy: ", ")
      switch (text.first, text.last) {
      case ("[", "]"): return .array(parts.map(word))
      case ("{", "}"):
        return .object(
          Dictionary(
            parts.map { part in
              let pair = part.components(separatedBy: ": ")
              return (pair[0], word(pair.dropFirst().joined(separator: ": ")))
            }, uniquingKeysWith: { $1 }))
      case ("'", "'") where text.count > 1: return .string(inner)
      default: return .string(text)
      }
    }
  }

  extension FakeDaemon {
    private struct HistoryPage: Encodable { let commits: [JSONObject] }

    func homePage(_ what: String, _ query: (String) -> String?) throws -> Data {
      guard let path = query("path") else { throw refusal(.invalidArgument) }
      switch what {
      case "file":
        guard let file = home.file(path) else { throw refusal(.notFound) }
        return try json(file)
      case "history":
        let last = Dictionary(
          home.changes.map { ($0.path, $0.commit) }, uniquingKeysWith: { $1 })
        let commits = home.changes.reversed().filter {
          $0.path == path || $0.path.hasPrefix(path + "/")
        }.map { change -> JSONObject in
          var fields: JSONObject = [
            "commit": .string(change.commit), "changeId": .string("chg_\(change.commit)"),
            "at": .integer(Int64(change.at)), "paths": .array([.string(change.path)]),
            "verb": .string(change.verb), "actor": .string(change.actor),
            "diff": .string(FakeHome.diff(change.path, change.before, change.after)),
          ]
          if change.verb == "create" {
            fields["stays"] = .string("first")
          } else if last[change.path] == change.commit {
            fields["back"] = .string(FakeHome.diff(change.path, change.after, change.before))
          } else {
            fields["stays"] = .string("later")
          }
          return fields
        }
        return try json(HistoryPage(commits: commits))
      default: throw refusal(.notFound)
      }
    }

    /// Nil for a route that is not one of these.
    func change(home what: String, _ fields: JSONObject, by device: DeviceId) throws -> Data? {
      let path: String
      let text: String?
      switch what {
      case "file":
        guard case .string(let name)? = fields["path"], case .string(let new)? = fields["text"],
          case .string(let base)? = fields["baseCommit"]
        else { throw refusal(.invalidArgument) }
        if let commit = home.commits[name], commit != base {
          var details: JSONObject = ["path": .string(name), "commit": .string(commit)]
          details["text"] = home.files[name].map(JSONValue.string) ?? .null
          throw refusal(.conflict, details)
        }
        (path, text) = (name, new)
      case "revert":
        guard case .string(let id)? = fields["commit"],
          let change = home.changes.first(where: { id == "chg_\($0.commit)" || id == $0.commit })
        else { throw refusal(.notFound) }
        guard home.files[change.path] == change.after else {
          throw refusal(.conflict, ["path": .string(change.path)])
        }
        (path, text) = (change.path, change.before)
      default: return nil
      }
      let commit = home.write(
        path, text, at: now().millis, by: "owner:\(device)",
        verb: what == "file" ? "edit" : "revert")
      let parts = path.split(separator: "/").map(String.init)
      append(
        .homeChanged(
          HomeChanged(bot: parts.first == "bots" ? parts[1] : nil, path: path, commit: commit)),
        in: nil)
      return try json(
        FileEditAnswer(
          commit: commit, changeId: "chg_\(commit)",
          pendingId: home.needsSignature.contains(path) ? id("prp") : nil))
    }
  }
#endif
