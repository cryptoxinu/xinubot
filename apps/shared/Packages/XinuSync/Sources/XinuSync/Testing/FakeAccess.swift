#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// A change of the choice "Full access" that waits for a signature.
  struct FakeAccess: Sendable {
    static let every = "full_access"

    let id: ProposalId
    let diff: String
    let settings: [(key: String, value: JSONValue)]
    /// The version of the rules that it was put down over.
    let version: Int

    /// Whether a setting belongs to the choice: such ones are changed by themselves.
    static func has(_ key: String) -> Bool {
      key == every || key.hasSuffix(".\(every)") || key.hasPrefix("send.")
    }
  }

  extension FakeDaemon {
    /// A change that waits, from here or from another device.
    @discardableResult
    public func wait(
      for settings: [(key: String, value: JSONValue)], saying diff: String,
      as name: ProposalId? = nil
    ) -> ProposalId {
      let id = name ?? self.id("prp")
      accessWaiting.append(
        FakeAccess(
          id: id, diff: diff, settings: settings, version: self.settings.policyVersion))
      return id
    }

    /// What only takes away holds at once, as R-163 has it. Nil when it is about something else.
    func stageAccess(_ items: [JSONValue]) throws -> Data? {
      let settings: [(key: String, value: JSONValue)] = items.compactMap {
        guard case .object(let item) = $0, item["kind"] == .string("thing_setting"),
          case .string(let key)? = item["key"], FakeAccess.has(key), let value = item["value"]
        else { return nil }
        return (key, value)
      }
      guard settings.count == items.count else { return nil }
      let isNarrower = settings.allSatisfy {
        [.string("ask_first"), .string("show")].contains($0.value)
      }
      let diff = wordsOfChange(settings)
      let id = wait(for: settings, saying: diff)
      let version = self.settings.policyVersion
      if isNarrower {
        dropAccess(id)
        put(settings)
      }
      return try json(
        PolicyPendingAnswer(
          pendingId: id, diff: diff, diffDigest: sha256Hex(diff), policyVersion: version,
          inForce: isNarrower ? true : nil))
    }

    /// False when no such change waits here.
    @discardableResult
    func dropAccess(_ id: ProposalId) -> Bool {
      let count = accessWaiting.count
      accessWaiting.removeAll { $0.id == id }
      return accessWaiting.count < count
    }

    /// False when no such change waits here.
    func signAccess(_ body: OwnerPolicy, by device: DeviceId) throws -> Bool {
      guard let change = accessWaiting.first(where: { $0.id == body.pendingId }) else {
        return false
      }
      guard sha256Hex(change.diff) == body.diffDigest else { throw refusal(.approvalMismatch) }
      try check(body, over: change.version)
      dropAccess(change.id)
      put(change.settings)
      for card in cards where proposal(in: card) == change.id { resolve(card.id, by: device) }
      return true
    }

    var accessItems: [Rules.Item] {
      settings.choices.sorted { $0.key < $1.key }.map {
        Rules.Item(kind: "thing_setting", key: $0.key, value: $0.value)
      }
    }

    var accessPending: [[String: Any]] {
      accessWaiting.map {
        [
          "pendingId": $0.id, "diff": $0.diff, "diffDigest": sha256Hex($0.diff),
          "createdAt": now().millis, "fromDisk": false, "policyVersion": $0.version,
          "words": $0.settings.map { "\($0.key) in short" },
        ]
      }
    }

    /// As the real one works it out: the choice of a bot goes before that of every bot.
    var fullAccess: Rules.FullAccess {
      func standing(_ key: String) -> Rules.FullAccess.Standing? {
        settings.choices[key].map {
          guard case .object(let on) = $0 else { return .init(.askFirst) }
          return .init(.full, news: on["manifest"] != manifest.map(JSONValue.string))
        }
      }
      let every = standing(FakeAccess.every) ?? .init(.none)
      return Rules.FullAccess(
        manifest: manifest, reaches: reaches, every: every,
        bots: bots.map { bot in
          let own = standing("\(bot.slug).\(FakeAccess.every)")
          let mode = right("mode", of: bot.slug, else: .string("ask"))
          return .init(
            bot.slug, own: own != nil, own ?? every,
            onlyReads: mode == .string("read_only") ? true : nil)
        })
    }

    private func put(_ new: [(key: String, value: JSONValue)]) {
      set {
        // One tap on "Ask first" for every bot takes back what single bots have of their own, too.
        if new.contains(where: { $0.key == FakeAccess.every && $0.value == .string("ask_first") }) {
          for (key, value) in $0.choices where key.hasSuffix(".\(FakeAccess.every)") {
            if case .object = value { $0.choices[key] = .string("ask_first") }
          }
        }
        for (key, value) in new { $0.choices[key] = value == .null ? nil : value }
        $0.policyVersion += 1
        $0.note("policy")
      }
    }
  }
#endif
