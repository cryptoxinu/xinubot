#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// The changes of the rules that the stand-in of another lane keeps, and what becomes of one.
  public struct RulesBeside: Sendable {
    let now: @Sendable () -> PolicyNow
    /// The owner signed this one. False when it does not wait there.
    let sign: @Sendable (OwnerPolicy) -> Bool
    let drop: @Sendable (ProposalId) -> Bool

    public init(
      now: @escaping @Sendable () -> PolicyNow, sign: @escaping @Sendable (OwnerPolicy) -> Bool,
      drop: @escaping @Sendable (ProposalId) -> Bool
    ) {
      (self.now, self.sign, self.drop) = (now, sign, drop)
    }
  }

  /// What the daemon in the process says of its Mac: limits, rules, health, the log, and how far it is set up. A plain
  /// one has everything it needs.
  public struct FakeSettings: Sendable {
    public struct Limit: Sendable {
      public var ceiling: Int
      public var spent = 0
      public var reachedOn: String?
      public init(_ ceiling: Int, spent: Int = 0, reachedOn: String? = nil) {
        (self.ceiling, self.spent, self.reachedOn) = (ceiling, spent, reachedOn)
      }
    }
    /// A change of the rules that nobody signed yet.
    public struct Waiting: Sendable {
      public let id: String
      let diff: String
      public let words: [String]
      /// Where a model may answer once it is signed.
      let spaces: Set<Slug>
      public init(id: String, diff: String, words: [String] = [], spaces: Set<Slug> = []) {
        (self.id, self.diff, self.words, self.spaces) = (id, diff, words, spaces)
      }
    }

    public var limits: [String: Limit] = [
      "month": Limit(100_000_000, spent: 34_200_000), "day": Limit(10_000_000, spent: 1_850_000),
      "unattended_day": Limit(2_000_000, spent: 400_000),
    ]
    public var waiting: [Waiting] = []
    public var policyVersion = 3
    /// The spaces in which a model may answer.
    public var answers: Set<Slug> = ["personal", "work"]
    public var hasAsked = true
    public var hostIsReady = true
    /// Pausing takes effect only when the test lets it.
    public var isPaused = false
    /// What was handed over, by its name. A test looks whether it is this and nowhere else.
    public var secrets: [String: String] = [:]
    /// Devices that the owner has still to answer for, and that no other than this one could ask about.
    public var inQuestion: [DeviceId] = []
    public var unpriced: [String] = []
    public var prices: [JSONObject] = []
    /// Parts that do not work, beside the ones that do.
    public var faults: [HealthComponent] = []
    public var dates: [DateRow] = []
    public var askedMost: (count: Int, words: String)?
    /// Drafts stay on the device that wrote them.
    public var keepsDraftsApart = false
    /// The log of what was done, from entry 1.
    public var audit: [AuditEntry] = []

    public init() { for _ in 0..<3 { note("start") } }

    /// Paired a moment ago, and nothing else.
    public static var fresh: FakeSettings {
      var new = FakeSettings()
      (new.limits, new.answers, new.hasAsked) = ([:], [], false)
      return new
    }

    public mutating func note(_ kind: String) {
      let (n, before) = (audit.count + 1, audit.last?.hash ?? "")
      audit.append(
        AuditEntry(
          n: n, prevHash: before, hash: sha256Hex("\(before) \(n) \(kind)"), kind: kind,
          body: .object([:]), bodyDigest: sha256Hex(kind), at: n * 1000))
    }

    /// The rows of "Set up", as `daemon/src/gateway/setup.ts` works them out.
    var rows: [SetupRow] {
      let canAnswer = !answers.isEmpty
      let hasLimits = limits["day"] != nil && limits["month"] != nil
      func row(_ name: SetupRow.Name, _ isDone: Bool, _ reason: String) -> SetupRow {
        SetupRow(name: name, state: isDone ? .done : .next, reason: isDone ? nil : reason)
      }
      return [
        row(.host, hostIsReady, "Xinu Host on the Mac does not answer. Open it there."),
        row(.pair, true, ""),
        row(.limits, hasLimits, "Say how much Xinu Bot may spend in a day and in a month."),
        row(.modelKey, canAnswer, "Sign in to a model: with a plan, or with a key."),
        hasAsked || canAnswer
          ? row(.ask, hasAsked, "Ask your first question.")
          : SetupRow(name: .ask, state: .later, reason: "After a model can answer."),
        SetupRow(name: .backup, state: .later), SetupRow(name: .accounts, state: .later),
        SetupRow(name: .voices, state: .later),
      ]
    }
  }

  extension FakeDaemon {
    /// Changes the settings, and tells the devices when a row of "Set up" moved, as the daemon does.
    public func set(_ change: @Sendable (inout FakeSettings) -> Void) {
      let before = settings.rows
      change(&settings)
      if settings.rows != before {
        append(.healthChanged(HealthChanged(component: "setup", state: "ok")), in: nil)
      }
    }

    /// Somebody else's device came in at the Mac.
    public func enrol(other id: DeviceId, name: String) {
      enrol(id, signPub: "other \(id)")
      names[id] = name
      append(.deviceEnrolled(DeviceEnrolled(device: record(id))), in: nil)
    }

    private func record(_ id: DeviceId) -> DeviceRecord {
      DeviceRecord(
        id: id, name: names[id] ?? "Phone", kind: .phone, state: .enrolled,
        lastSeenAt: now().millis, canApprove: true, hostInstalled: false, presence: .offline)
    }

    /// The pages about the Mac. Nil for every other path.
    func page(_ words: [String], _ query: (String) -> String?) throws -> Data? {
      switch words {
      case ["setup"]: return try json(SetupAnswer(rows: settings.rows))
      case ["health"]:
        let fine = ["gateway", "store", "engine", "policy", "models", "push", "host"].map {
          HealthComponent(component: $0, state: "ok")
        }.filter { part in !settings.faults.contains { $0.component == part.component } }
        return try json(
          HealthAnswer(components: settings.faults + fine, dates: settings.dates))
      case ["audit", "head"]:
        return try json(
          AuditHead(n: settings.audit.last?.n ?? 0, hash: settings.audit.last?.hash ?? ""))
      case ["audit"]:
        let after = query("after").flatMap(Int.init) ?? 0
        let kind = query("q")
        let found = settings.audit.filter { $0.n > after && (kind == nil || $0.kind == kind) }
        return try json(AuditPage(entries: found, more: false))
      case ["devices"]:
        return try json(["devices": devices.keys.sorted().map(record)])
      case ["policy"]:
        return try plain(rules)
      case ["usage"]: return try plain(usage)
      case ["prices"]:
        return try plain([
          "prices": [String](),
          "missing": settings.unpriced.map { ["provider": "openai", "model": $0] },
        ])
      case ["models", "usage"]:
        return try plain(["profiles": settings.answers.isEmpty ? [] : [signIn]])
      default: return nil
      }
    }

    /// What the owner does on them. Nil for every other route.
    func change(_ words: [String], _ fields: JSONObject, by device: DeviceId) throws -> Data? {
      switch (words[0], words.last ?? "") {
      case ("pause", _):
        guard !settings.isPaused else { break }
        settings.isPaused = true
        append(.systemPaused(PausedOrResumed(by: device)), in: nil)
      case ("resume", _):
        _ = try owner(fields, [.resume], device)
        guard settings.isPaused else { break }
        settings.isPaused = false
        append(.systemResumed(PausedOrResumed(by: device)), in: nil)
      case ("limits", "raise"):
        guard case .limit(let body) = try owner(fields, [.limit], device) else { break }
        set {
          $0.limits[body.limit, default: .init(0)].ceiling = body.ceilingMicro
          $0.note("limit")
        }
        if countsLater { throw refusal(.timeout, ["reason": .string("counts_later")]) }
      case ("secrets", let name):
        guard case .string(let value)? = fields["value"] else { throw refusal(.invalidArgument) }
        settings.secrets[name] = value
      case ("prices", _):
        guard case .object(let entry)? = fields["entry"] else { throw refusal(.invalidArgument) }
        settings.prices.append(entry)
        if case .string(let model)? = entry["model"] { settings.unpriced.removeAll { $0 == model } }
      case ("policy", "pending"): throw refusal(.unsupported)
      case ("policy", "decline"):
        if rulesBeside?.drop(words[2]) == true { break }
        guard settings.waiting.contains(where: { $0.id == words[2] }) else {
          throw refusal(.notFound)
        }
        settings.waiting.removeAll { $0.id == words[2] }
      case ("policy", "confirm"):
        guard fields["authority"] != nil else { return nil }
        guard case .policy(let body) = try owner(fields, [.policy, .folder], device) else {
          throw refusal(.unsupported)
        }
        if rulesBeside?.sign(body) == true {
          if countsLater { throw refusal(.timeout, ["reason": .string("counts_later")]) }
          break
        }
        guard let change = settings.waiting.first(where: { $0.id == body.pendingId }),
          sha256Hex(change.diff) == body.diffDigest
        else { throw refusal(.approvalMismatch) }
        guard body.policyVersion == settings.policyVersion else { throw refusal(.conflict) }
        set {
          $0.waiting.removeAll { $0.id == change.id }
          $0.answers.formUnion(change.spaces)
          $0.policyVersion += 1
          $0.note("policy")
        }
        if countsLater { throw refusal(.timeout, ["reason": .string("counts_later")]) }
      default: return nil
      }
      return Data("{}".utf8)
    }

    // MARK: The rules

    private var rules: [String: Any] {
      get throws {
        let others = rulesBeside?.now()
        let asked = try loose(others?.pending ?? []).map {
          $0.merging(["createdAt": now().millis, "fromDisk": false]) { given, _ in given }
        }
        var all: [String: Any] = [
          "policyVersion": settings.policyVersion, "items": try loose(others?.items ?? []),
          "pending": waiting + asked,
        ]
        if let folders = others?.folders { all["folders"] = try loose(folders) }
        return all
      }
    }

    private func loose(_ rows: [some Encodable]) throws -> [[String: Any]] {
      try JSONSerialization.jsonObject(with: JSONEncoder().encode(rows)) as? [[String: Any]] ?? []
    }

    private var waiting: [[String: Any]] {
      settings.waiting.map {
        [
          "pendingId": $0.id, "diff": $0.diff, "diffDigest": sha256Hex($0.diff),
          "createdAt": now().millis, "fromDisk": false, "policyVersion": settings.policyVersion,
          "words": $0.words,
        ]
      }
    }

    // MARK: What was spent

    private var usage: [String: Any] {
      let calendar = Calendar.current
      let costs = [0, 0, 0, 1.9, 2.4, 0.8, 3.1, 1.2, 0, 2.2, 1.4, 2.9, 0.6, 1.85]
      let hasSpent = !settings.limits.isEmpty
      let days = costs.enumerated().map { index, dollars -> [String: Any] in
        let day = calendar.date(byAdding: .day, value: index - costs.count + 1, to: now()) ?? now()
        return ["day": Self.day(day), "costMicro": hasSpent ? Int(dollars * 1_000_000) : 0]
      }
      let shares = [18_900_000, 9_100_000, 6_200_000]
      let order = ["month", "day", "unattended_day"]
      let keys = settings.limits.keys.sorted {
        (order.firstIndex(of: $0) ?? 9, $0) < (order.firstIndex(of: $1) ?? 9, $1)
      }
      var answer: [String: Any] = [
        "zone": "Etc/UTC", "byDay": days,
        "byBot": hasSpent
          ? zip(bots, shares).map { ["bot": $0.slug, "costMicro": $1] as [String: Any] } : [],
        "byAutomation": hasSpent && !bots.isEmpty
          ? [["bot": bots[0].slug, "automation": "morning-overview", "costMicro": 2_300_000]] : [],
        "byProvider": [["provider": "anthropic", "costMicro": hasSpent ? 34_200_000 : 0]],
        "limits": keys.map { key -> [String: Any] in
          let limit = settings.limits[key] ?? .init(0)
          let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
          var row: [String: Any] = [
            "limit": parts[0], "spentMicro": limit.spent, "heldMicro": 0,
            "ceilingMicro": limit.ceiling, "leftMicro": limit.ceiling - limit.spent,
          ]
          if parts.count > 1 { row["scope"] = parts[1] }
          if let day = limit.reachedOn { row["reachedOn"] = day }
          return row
        },
        "credits": [], "possibleOverrunMicro": 0,
      ]
      if let asked = settings.askedMost, let bot = bots.first {
        answer["askedMost"] = [
          "ruleId": "rul_1", "count": asked.count, "bot": bot.slug, "words": asked.words,
        ]
      }
      return answer
    }

    private var signIn: [String: Any] {
      let used = ["requests": 42, "tokens": 310_000, "costMicro": 1_850_000]
      return [
        "provider": "anthropic", "profile": "key", "label": "Anthropic, your key",
        "paidBy": "request", "state": "ok", "left": "unknown", "today": used, "month": used,
      ]
    }

    /// `2027-03-09`.
    public static func day(_ date: Date) -> String {
      let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
      return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    private func plain(_ value: [String: Any]) throws -> Data {
      try JSONSerialization.data(withJSONObject: value)
    }
  }
#endif
