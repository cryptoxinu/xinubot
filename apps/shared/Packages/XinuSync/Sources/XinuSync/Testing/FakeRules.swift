#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// The rules for single acts, the rights of bots and what the owner refused, as `daemon/src/policy/staging.ts` takes a
  /// change of them.
  extension FakeDaemon {
    private static let kinds = ["thing_setting", "bot_permission", "denial"]

    /// Nil when it is about something else.
    func stageRules(_ items: [JSONValue]) throws -> Data? {
      let changes: [Rules.Item] = items.compactMap {
        guard case .object(let item) = $0, case .string(let kind)? = item["kind"],
          Self.kinds.contains(kind), case .string(let key)? = item["key"], let value = item["value"]
        else { return nil }
        return Rules.Item(kind: kind, key: key, value: value)
      }
      guard changes.count == items.count else { return nil }
      try changes.forEach(check)
      let diff = changes.map(line).joined(separator: "\n")
      let id = id("prp")
      let version = settings.policyVersion
      // What only takes away holds at once.
      if changes.allSatisfy({ $0.key.hasPrefix("local_only.") && $0.value == .bool(true) }) {
        put(changes)
        return try json(
          PolicyPendingAnswer(
            pendingId: id, diff: diff, diffDigest: sha256Hex(diff), policyVersion: version + 1,
            inForce: true))
      }
      var change = FakeSettings.Waiting(id: id, diff: diff, words: changes.map(words))
      (change.changes, change.version) = (changes, version)
      settings.waiting.append(change)
      return try json(
        PolicyPendingAnswer(
          pendingId: id, diff: diff, diffDigest: sha256Hex(diff), policyVersion: version))
    }

    private func check(_ item: Rules.Item) throws {
      switch item.kind {
      case "denial":
        guard item.value == .null else { throw refusal(.invalidArgument) }
        guard settings.denials.contains(where: { $0.id == item.key }) else {
          throw refusal(.conflict)
        }
      case "bot_permission":
        let bot = item.key.split(separator: ".").first.map(String.init)
        guard bots.contains(where: { $0.slug == bot }) else { throw refusal(.notFound) }
        if item.key.hasSuffix(".primary"), item.value != .bool(true) {
          throw refusal(.invalidArgument)
        }
      default: break
      }
    }

    /// Letter by letter, and what it means below, as the daemon writes it.
    private func line(_ item: Rules.Item) -> String {
      guard item.kind != "denial" else {
        return "No longer \"Never\": the bot may ask again for \(item.key) (loosens)"
      }
      func text(_ value: JSONValue?) -> String {
        guard let value, value != .null else { return "not set" }
        return (try? canonicalJson(value)) ?? ""
      }
      let before = settings.item(item.kind, item.key)?.value
      return "\(item.kind) \(item.key): \(text(before)) -> \(text(item.value))"
        + (loosens(item, before) ? " (loosens)" : "") + "\n\(words(item))."
    }

    private func loosens(_ item: Rules.Item, _ before: JSONValue?) -> Bool {
      func rank(_ value: JSONValue?, _ order: [String]) -> Int? {
        guard case .string(let word)? = value else { return nil }
        return order.firstIndex(of: word)
      }
      if item.key.hasSuffix(".mode") {
        let order = ["read_only", "ask", "run_everything"]
        return rank(item.value, order) ?? 1 > rank(before, order) ?? 1
      }
      if item.key.contains("/") {
        let order = ["block", "always_ask", "allow"]
        return rank(item.value, order) ?? 2 > rank(before, order) ?? 2
      }
      return true
    }

    private func words(_ item: Rules.Item) -> String {
      item.words ?? "\(item.key) in a sentence"
    }

    /// In force from now on.
    func put(_ changes: [Rules.Item]) {
      for item in changes {
        switch (item.kind, item.key.split(separator: ".", maxSplits: 1).last) {
        case ("denial", _): settings.denials.removeAll { $0.id == item.key }
        case ("bot_permission", "primary"):
          let bot = item.key.split(separator: ".").first.map(String.init)
          for at in bots.indices { bots[at].primary = bots[at].slug == bot }
        default:
          settings.items.removeAll { $0.kind == item.kind && $0.key == item.key }
          if item.value != .null { settings.items.append(item) }
        }
      }
      settings.policyVersion += 1
      settings.note("policy")
    }

    /// `BOT.yaml` begins with these, and a signed change goes before them.
    func right(_ name: String, of bot: Slug, else usual: JSONValue) -> JSONValue {
      settings.item("bot_permission", "\(bot).\(name)")?.value ?? usual
    }
  }

  extension FakeSettings {
    public func item(_ kind: String, _ key: String) -> Rules.Item? {
      items.first { $0.kind == kind && $0.key == key }
    }
  }
#endif
