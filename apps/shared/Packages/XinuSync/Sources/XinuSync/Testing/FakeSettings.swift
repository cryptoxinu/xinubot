#if DEBUG
  import CryptoKit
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
      /// Those whose digest the change alters.
      public var automations: [AutomationRef] = []
      /// Where a model may answer once it is signed.
      let spaces: Set<Slug>
      /// What holds once it is signed.
      var changes: [Rules.Item] = []
      /// The version of the rules that it was put down over. Nil: that of today, whatever it is.
      public var version: Int?
      public init(
        id: String, diff: String, words: [String] = [], automations: [AutomationRef] = [],
        spaces: Set<Slug> = []
      ) {
        (self.id, self.diff, self.words, self.spaces) = (id, diff, words, spaces)
        self.automations = automations
      }
    }

    /// False: a daemon from before the owner could keep a view.
    public var keepsViews = true
    public var limits: [String: Limit] = [
      "month": Limit(100_000_000, spent: 34_200_000), "day": Limit(10_000_000, spent: 1_850_000),
      "unattended_day": Limit(2_000_000, spent: 400_000),
    ]
    public var waiting: [Waiting] = []
    /// The folders that bots may use, and what they may do without asking.
    public var folders: [Rules.Folder] = []
    public var grants: [Rules.Grant] = []
    var shares: [FakeShare] = []
    /// What is in force of the rules for single acts, of the rights of bots and of the other kinds.
    public var items: [Rules.Item] = []
    /// What the owner refused for good.
    public var denials: [Rules.Denial] = []
    /// Which service copies a folder, by its path.
    public var copiedBy: [String: String] = [:]
    public var policyVersion = 3
    /// Those that the last signed change named.
    public internal(set) var signedAutomations: [AutomationRef] = []
    /// The spaces in which a model may answer.
    public var answers: Set<Slug> = ["personal", "work"]
    public var hasAsked = true
    public var hostIsReady = true
    /// What the Mac needs to be left alone, and how far a restart of it is.
    public var host = FakeSettings.leftAlone
    public var twoCanApprove = true
    /// Pausing takes effect only when the test lets it.
    public var isPaused = false
    /// What was handed over, by its name. A test looks whether it is this and nowhere else.
    public var secrets: [String: String] = [:]
    /// Devices that the owner has still to answer for, and that no other than this one could ask about.
    public var inQuestion: [DeviceId] = []
    /// The owner is still asked about the device that this fake talks to: what it is told of that.
    public var sayFirst: String?
    /// New devices for which it cannot say that they are the owner's.
    public var notByYou: [NotByYou] = []
    /// What each device has at work.
    public var work: [DeviceId: [DeviceWork]] = [:]
    /// Those that were removed as lost.
    public var lost: Set<DeviceId> = []
    /// How many things in the vault can be seen on it alone.
    public var onlyThere: [DeviceId: Int] = [:]
    /// Otherwise the device that asks is not told how many.
    public var countsVault = true
    /// Devices whose approval key is dead or that never had one.
    public var cannotApprove: Set<DeviceId> = []
    /// Devices that no notice reaches.
    public var silent: Set<DeviceId> = []
    public var unpriced: [String] = []
    public var prices: [JSONObject] = []
    /// The Macs that help, as they are without a word of the owner's. What was signed for one is in `items`.
    public var macs = NodesAnswer(open: false, nodes: [])
    /// Parts that do not work, beside the ones that do.
    public var faults: [HealthComponent] = []
    public var dates: [DateRow] = []
    public var askedMost: (count: Int, words: String)?
    /// Drafts stay on the device that wrote them.
    public var keepsDraftsApart = false
    /// What the owner chose of full access, by the key of the setting.
    public var choices: [String: JSONValue] = [:]
    /// "Set up" is past that choice, whatever `choices` holds.
    public var hasChosen = true
    public var hasPermissions = true
    /// The log of what was done, from entry 1.
    public var audit: [AuditEntry] = []

    public init() { for _ in 0..<3 { note("start") } }

    /// Each with the house that the owner has signed for it, and with what it may be lent for.
    var helping: NodesAnswer {
      var answer = macs
      answer.nodes = macs.nodes.map { mac in
        func isSigned(_ what: String) -> Bool {
          item("thing_setting", "node:\(mac.id):ns:\(what)")?.value == .object(["v": .integer(1)])
        }
        var mac = mac
        if mac.canLend != nil {
          mac.mayLend = NodeLending(desk: isSigned("desk"), shell: isSigned("shell"))
        }
        guard case .object(let house)? = item("thing_setting", "node:\(mac.id):ns:house")?.value,
          case .string(let name)? = house["name"], case .string(let mark)? = house["mark"]
        else { return mac }
        mac.house = NodeHouse(name: name, isThere: mark == mac.here, devices: 0)
        return mac
      }
      return answer
    }

    /// A Mac that is ready but for one row, and one that nobody has measured.
    public static let leftAlone = HostAnswer(
      rows: [
        HostRow(
          id: "mains", title: "Power", state: .right, detail: "This Mac is plugged in.", since: 1,
          isChosen: false),
        HostRow(
          id: "os_updates", title: "macOS updates", state: .wrong,
          detail:
            "macOS may restart this Mac for an update, and your bots then wait until somebody signs in there. Switch it off in System Settings, under General and Software Update.",
          since: 1, isChosen: false),
        HostRow(
          id: "clock", title: "Clock", state: .unknown("unknown"),
          detail: "This could not be read.", since: 1, isChosen: false),
      ], ready: "Not yet.", next: "os_updates",
      restart: HostRestartView(
        state: .none, suggestedMinutes: 10, mostMinutes: 120,
        steps: [
          "At the Mac, open Terminal in the account of an administrator.",
          "Type \"sudo fdesetup authrestart\" and press Return.",
          "Someone has to sign in at the Mac.",
        ]))

    /// Paired a moment ago, and nothing else.
    public static var fresh: FakeSettings {
      var new = FakeSettings()
      (new.limits, new.answers, new.hasAsked) = ([:], [], false)
      (new.hasChosen, new.hasPermissions, new.twoCanApprove) = (false, false, false)
      return new
    }

    public var auditPage = 200
    public var sent: [SentItem] = []
    public var replacedAfterFirstPart: Data?
    public var sharedFiles:
      [String: (space: Slug, folder: FolderId, version: String, bytes: Data)] = [:]

    public mutating func note(_ kind: String, _ body: JSONObject = [:], at: Millis? = nil) {
      let (n, before) = (audit.count + 1, audit.last?.hash ?? "")
      audit.append(
        AuditEntry(
          n: n, prevHash: before, hash: sha256Hex("\(before) \(n) \(kind)"), kind: kind,
          body: .object(body), bodyDigest: sha256Hex(kind), at: at ?? n * 1000))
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
        row(
          .secondDevice, twoCanApprove,
          "Add a phone, or a Mac with Touch ID. If you lose one, the other still approves."),
        row(
          .access, hasChosen || choices[FakeAccess.every] != nil,
          "Choose whether bots ask you first, or work with full access."),
        row(
          .permissions, hasPermissions,
          "2 permissions are still to give. Open \"Permissions\" in Xinu Host on the Mac."),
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

    func record(_ id: DeviceId) -> DeviceRecord {
      DeviceRecord(
        id: id, name: names[id] ?? "Phone",
        kind: kinds[id] ?? (offered[id] == nil ? .phone : .mac), state: .enrolled,
        lastSeenAt: now().millis, canApprove: !settings.cannotApprove.contains(id),
        opensVault: room.wraps[id] == nil ? nil : true,
        approvalKeyId: approvalKey(of: id), hostInstalled: besideHost.contains(id),
        presence: .offline)
    }

    /// The pages about the Mac. Nil for every other path.
    func page(_ words: [String], _ query: (String) -> String?) throws -> Data? {
      switch words {
      case ["setup"]: return try json(SetupAnswer(rows: settings.rows))
      case ["host"]: return try json(settings.host)
      case ["health"]:
        let fine = ["gateway", "store", "engine", "policy", "models", "push", "host"].map {
          HealthComponent(component: $0, state: "ok")
        }.filter { part in !settings.faults.contains { $0.component == part.component } }
        return try json(
          HealthAnswer(components: settings.faults + fine, dates: settings.dates))
      case ["folders"]:
        if let file = query("file") {
          guard let entry = settings.sharedFiles[file], entry.space == query("space"),
            entry.folder == query("folderId"), entry.version == query("version"),
            let offset = query("offset").flatMap(Int.init), (0...entry.bytes.count).contains(offset)
          else { throw refusal(.notFound) }
          let data = offset == 0 ? entry.bytes : (settings.replacedAfterFirstPart ?? entry.bytes)
          let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
          return try json(
            FolderFilesPage(
              files: [], chunk: data.dropFirst(offset).prefix(2).base64EncodedString(),
              sha256: digest))
        }
        return try json(FolderFilesPage(files: [], choices: []))
      case ["errands"] where query("sent") == "all":
        let found = settings.sent.filter { item in
          item.at < (query("before").flatMap(Int.init) ?? Int.max)
            && (query("q").map { item.what.contains($0) } ?? true)
        }
        let page = found.prefix(settings.auditPage)
        return try json(
          ErrandsAnswer(errands: [], sent: Array(page), more: found.count > page.count))
      case ["audit", "head"]:
        return try json(
          AuditHead(n: settings.audit.last?.n ?? 0, hash: settings.audit.last?.hash ?? ""))
      case ["audit"]:
        let after = query("after").flatMap(Int.init) ?? 0
        let words = query("q")
        // As `daemon/src/audit/log.ts`: the kind, a blank and the body, a page at a time and the oldest first.
        let found = try settings.audit.filter { entry in
          guard entry.n > after else { return false }
          return try words.map { "\(entry.kind) \(try canonicalJson(entry.body))".contains($0) }
            ?? true
        }
        let page = found.prefix(settings.auditPage)
        return try json(AuditPage(entries: Array(page), more: page.count < found.count))
      case ["nodes"]: return try json(settings.helping)
      case ["devices"]:
        return try json(
          DevicesAnswer(
            devices: devices.keys.sorted().map(record) + gone, sayFirst: settings.sayFirst,
            notByYou: settings.notByYou.isEmpty ? nil : settings.notByYou))
      case _ where words.first == "devices" && words.last == "work":
        return try json(
          DeviceWorkAnswer(
            work: settings.work[words[1]] ?? [],
            vault: settings.countsVault ? settings.onlyThere[words[1]] ?? 0 : nil))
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
      case ["models", "choice"] where query("scope") == "bot":
        return try modelPage(of: query("id") ?? "")
      default: return nil
      }
    }

    static let heldByRestart =
      "The Mac is about to be restarted. “Do not restart it” lets everything go on now."

    /// What the owner does on them. Nil for every other route.
    func change(_ words: [String], _ fields: JSONObject, by device: DeviceId) throws -> Data? {
      switch (words[0], words.last ?? "") {
      case ("pause", _):
        guard !settings.isPaused else { break }
        settings.isPaused = true
        append(.systemPaused(PausedOrResumed(by: device)), in: nil)
      case ("resume", _):
        guard case .resume(let body) = try owner(fields, [.resume], device) else {
          throw refusal(.approvalMismatch)
        }
        // Each holder lets go of its own hold alone.
        let isPrepared = settings.host.restart.state == .ready
        if body.only == nil, isPrepared {
          return try json(
            ["paused": .bool(true), "held": .string(Self.heldByRestart)] as JSONObject)
        }
        if restored?.seen == false {
          throw refusal(.conflict, ["reason": .string("restore_unread")])
        }
        guard settings.isPaused else { break }
        settings.isPaused = false
        settings.host.restart.state = .none
        settings.host.restart.expectedBackAt = nil
        append(.systemResumed(PausedOrResumed(by: device)), in: nil)
      case ("host", "leave"):
        guard
          let row = settings.host.rows.firstIndex(where: { $0.id == words[2] && $0.state == .wrong }
          )
        else { throw refusal(.notFound) }
        settings.host.rows[row].isChosen = true
        (settings.host.next, settings.host.ready) = (nil, "Yes.")
        return try json(settings.host)
      case ("host", "prepare"):
        guard case .restart(let body) = try owner(fields, [.restart], device) else {
          throw refusal(.approvalMismatch)
        }
        settings.isPaused = true
        settings.host.restart.state = .ready
        settings.host.restart.expectedBackAt = body.expectedBackAt
        append(
          .systemPaused(PausedOrResumed(by: "restart", nextExpectedAt: body.expectedBackAt)),
          in: nil)
        append(.hostRestarting(HostRestarting(expectedBackAt: body.expectedBackAt)), in: nil)
        return try json(settings.host)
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
      case ("grants", "revoke"):
        guard let grant = settings.grants.first(where: { $0.id == words[1] }) else {
          throw refusal(.notFound)
        }
        revoke(grant: grant.id)
        append(
          .grantChanged(
            GrantChanged(grantId: grant.id, state: .revoked, uses: 0, notAfter: end(of: grant))),
          in: nil)
      case ("nodes", "end"):
        guard let mac = settings.macs.nodes.firstIndex(where: { $0.id == words[1] }) else { break }
        settings.macs.nodes[mac].lent = nil
      case ("prices", _):
        guard case .object(let entry)? = fields["entry"] else { throw refusal(.invalidArgument) }
        settings.prices.append(entry)
        if case .string(let model)? = entry["model"] { settings.unpriced.removeAll { $0 == model } }
      case ("policy", "pending"): return try stage(fields)
      case ("policy", "decline"):
        if rulesBeside?.drop(words[2]) == true || dropAccess(words[2]) || dropShare(words[2]) {
          break
        }
        guard settings.waiting.contains(where: { $0.id == words[2] }) else {
          throw refusal(.notFound)
        }
        settings.waiting.removeAll { $0.id == words[2] }
      case ("policy", "confirm"):
        guard fields["authority"] != nil else { return nil }
        let signed = try owner(fields, [.policy, .folder], device)
        if case .folder(let folder) = signed {
          try sign(folder)
          break
        }
        guard case .policy(let body) = signed else { throw refusal(.unsupported) }
        if try rulesBeside?.sign(body) == true || signAccess(body, by: device) {
          if countsLater { throw refusal(.timeout, ["reason": .string("counts_later")]) }
          break
        }
        guard let change = settings.waiting.first(where: { $0.id == body.pendingId }),
          sha256Hex(change.diff) == body.diffDigest
        else { throw refusal(.approvalMismatch) }
        try check(body, over: change.version)
        // One that this change does not touch, or that is another version by now, is not signed with it.
        guard (body.automations ?? []).allSatisfy(change.automations.contains) else {
          throw refusal(.conflict)
        }
        settings.signedAutomations = body.automations ?? []
        set {
          $0.waiting.removeAll { $0.id == change.id }
          $0.answers.formUnion(change.spaces)
          if change.changes.isEmpty {
            $0.policyVersion += 1
            $0.note("policy")
          }
        }
        if !change.changes.isEmpty { put(change.changes) }
        if countsLater { throw refusal(.timeout, ["reason": .string("counts_later")]) }
      case ("folders", "close"): close(folder: words[1])
      case ("grants", "revoke"): revoke(grant: words[1])
      default: return nil
      }
      return Data("{}".utf8)
    }

    // MARK: The rules

    /// As in the daemon: neither what was put down nor what was signed may be of other rules than those of today.
    func check(_ signed: OwnerPolicy, over version: Int?) throws {
      let today = settings.policyVersion
      guard version ?? today == today else {
        throw refusal(.conflict, ["state": .string("lapsed")])
      }
      guard signed.policyVersion == today else {
        throw refusal(.conflict, ["policyVersion": .integer(Int64(today))])
      }
    }

    /// What the owner allows the bots. An entry of a provider is made by its own page (`FakeModels`).
    private func stage(_ fields: JSONObject) throws -> Data {
      guard case .array(let items)? = fields["items"], !items.isEmpty else {
        throw refusal(.invalidArgument)
      }
      if let answer = try stageAccess(items) ?? stageShare(items) ?? stageRules(items) {
        return answer
      }
      throw refusal(.unsupported)
    }

    private var rules: [String: Any] {
      get throws {
        let others = rulesBeside?.now()
        let asked = try loose(others?.pending ?? []).map {
          $0.merging(["createdAt": now().millis, "fromDisk": false]) { given, _ in given }
        }
        var all: [String: Any] = [
          "policyVersion": settings.policyVersion,
          "items": try (loose(settings.items) + loose(others?.items ?? []) + loose(accessItems)).map
          {
            $0.merging(["counts": true]) { given, _ in given }
          },
          "pending": try waitingChanges + asked + accessPending + (try sharesPending),
          "fullAccess": try loose([fullAccess])[0],
        ]
        all["folders"] =
          try loose(settings.folders)
          + loose(others?.folders ?? []).map {
            $0.merging(["path": "/Shared", "access": "read"]) { given, _ in given }
          }
        all["grants"] = try zip(settings.grants, loose(settings.grants)).map { grant, shown in
          shown.merging(["state": "in_force", "uses": 0, "notAfter": end(of: grant)]) { $1 }
        }
        all["denials"] = try loose(settings.denials)
        all["hostApproval"] =
          settings.item("thing_setting", "mac_approval_on_host")?.value == .string("allow")
        return all
      }
    }

    /// One that nobody can read here has an end all the same.
    private func end(of grant: Rules.Grant) -> Millis {
      grant.body?.notAfter ?? now().addingTimeInterval(90 * 86_400).millis
    }

    func loose(_ rows: [some Encodable]) throws -> [[String: Any]] {
      try JSONSerialization.jsonObject(with: JSONEncoder().encode(rows)) as? [[String: Any]] ?? []
    }

    private var waitingChanges: [[String: Any]] {
      get throws {
        // What was asked for over the rules of before has lapsed, so it is on no list any more.
        try settings.waiting.filter {
          $0.version ?? settings.policyVersion == settings.policyVersion
        }.map {
          var row: [String: Any] = [
            "pendingId": $0.id, "diff": $0.diff, "diffDigest": sha256Hex($0.diff),
            "createdAt": now().millis, "fromDisk": false,
            "policyVersion": $0.version ?? settings.policyVersion, "words": $0.words,
          ]
          if !$0.automations.isEmpty { row["automations"] = try loose($0.automations) }
          if !$0.changes.isEmpty {
            row["items"] = try loose(
              $0.changes.map { PolicyNow.Item(kind: $0.kind, key: $0.key, value: $0.value) })
          }
          return row
        }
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
        "byProvider": hasSpent
          ? [
            ["provider": "anthropic", "costMicro": 31_900_000],
            ["provider": "openai", "costMicro": 2_300_000, "estimated": true],
          ] : [],
        "limits":
          (keys.map { key -> [String: Any] in
            let limit = settings.limits[key] ?? .init(0)
            let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
            var row: [String: Any] = [
              "limit": parts[0], "spentMicro": limit.spent, "heldMicro": 0,
              "ceilingMicro": limit.ceiling, "leftMicro": limit.ceiling - limit.spent,
            ]
            if parts.count > 1 { row["scope"] = parts[1] }
            if let day = limit.reachedOn { row["reachedOn"] = day }
            return row
          }) + share,
        "credits": [], "possibleOverrunMicro": 0,
      ]
      if let asked = settings.askedMost, let bot = bots.first {
        answer["askedMost"] = [
          "ruleId": "mode.ask", "count": asked.count, "bot": bot.slug, "words": asked.words,
        ]
      }
      return answer
    }

    /// The part of the month for work without the owner. The Mac works it out and nobody sets it.
    private var share: [[String: Any]] {
      guard let month = settings.limits["month"] else { return [] }
      let ceiling = month.ceiling * 60 / 100
      return [
        [
          "limit": "unattended_month", "spentMicro": 3_100_000, "heldMicro": 0,
          "ceilingMicro": ceiling, "leftMicro": max(0, ceiling - 3_100_000),
        ]
      ]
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
