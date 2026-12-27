#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// An invented earlier assistant on the way over, with a line of every kind that the list has. It reads no file.
  public struct FakeImports: Sendable {
    public struct Started: Sendable, Equatable {
      public let isDry: Bool
      public let input: JSONObject
    }
    /// All that the app has begun, in order.
    public private(set) var started: [Started] = []
    /// The Mac may not open the folder where it is.
    public var cannotRead = false
    /// It takes until this is taken back.
    public var isSlow = false
    public private(set) var stopped = false
    /// So many lines on one page.
    public var page = 200
    /// The calls of the one tap, as they came.
    public private(set) var kept: [[ProposalId]] = []

    public static let bot = "prp_import_bot"
    public var known: [ImportedLine] = [
      Self.line("tea", "You drink your tea without milk", "MEMORY.md", bot: "atlas"),
      Self.line(
        "old", "Your van is in the shop until May", "MEMORY.md", bot: "atlas", about: "van",
        ticked: false),
      Self.line("van", "Your van is back from the shop", "MEMORY.md", bot: "atlas", about: "van"),
      Self.line(
        "walk", "You walk the long way home on Fridays", "memory/2026-03-14.md", isNote: true),
      Self.line(
        "seat", "You like a seat by the window", "USER.md", against: "You like a seat on the aisle"),
      Self.line("back", "Your back hurts when you sit for long", "USER.md", sensitive: true),
    ]
    public var bots = [
      ImportedBot(
        proposalId: Self.bot, state: .open, slug: "atlas", name: "Atlas", brings: 1, notes: [])
    ]
    public var tasks = [
      ImportedWork(
        proposalId: "prp_import_task", state: .open, name: "Weekly shop",
        text: "What to buy, and where", notes: ["Its script is kept as text and never runs"])
    ]
    public var routines = [
      ImportedWork(
        proposalId: "prp_import_routine", state: .open, name: "Morning news",
        text: "Say what is new, in five lines", when: "Every day at 7:30", bot: "atlas",
        waitsFor: "atlas", notes: [])
    ]
    /// The old conversations, as the one line that they have.
    public var conversations: ImportedChats? = ImportedChats(
      count: 412, from: 1_741_600_000_000, to: 1_794_600_000_000, state: .open)
    /// The suggestions of lines that are too long for the list.
    public var wholes: [ProposalRecord] = []
    private var taken = 0

    public init() {}

    private static func line(
      _ id: String, _ text: String, _ source: String, bot: String? = nil, about: String? = nil,
      ticked: Bool = true, isNote: Bool = false, against: String? = nil, sensitive: Bool = false
    ) -> ImportedLine {
      ImportedLine(
        proposalId: "prp_import_\(id)", kind: isNote ? .note : .fact, text: text, source: source,
        bot: bot, ticked: ticked && against == nil && !sensitive,
        sensitive: sensitive ? true : nil, about: about,
        contradicts: against.map { ImportedAgainst(factId: "fct_seat", text: $0) }, notes: [])
    }

    /// Whether this suggestion belongs to an import.
    func holds(_ id: ProposalId) -> Bool {
      known.contains { $0.proposalId == id }
        || bots.contains { $0.proposalId == id && $0.state == .open }
        || (tasks + routines).contains { $0.proposalId == id && $0.state == .open }
    }

    var waiting: [ProposalRecord] {
      guard started.contains(where: { !$0.isDry }) else { return [] }
      return bots.filter { $0.state == .open }.map {
        ProposalRecord(
          id: $0.proposalId, kind: .bot, target: "bots/\($0.slug)", diff: Self.text,
          origin: .imported, source: .object([:]), tainted: true, state: .open, createdAt: 0)
      }
    }
    private static let text = """
      A new bot: atlas
      Its name: Atlas
      bot_permission atlas.spaces: not set -> ["personal"] (loosens)

      --- /dev/null
      +++ bots/atlas/SOUL.md
      @@ -0,0 +1,1 @@
      +Helps with the days.

      """

    public mutating func begin(_ input: JSONObject) -> String {
      stopped = false
      started.append(Started(isDry: input["dryRun"] == .bool(true), input: input))
      return "imp_\(started.count)"
    }

    func now(_ id: String) -> ImportAnswer? {
      guard let number = Int(id.dropFirst(4)), started.indices.contains(number - 1) else {
        return nil
      }
      let isFolder = started[number - 1].input["root"] != nil
      if isSlow, !stopped {
        return ImportAnswer(id: id, kind: .folder, state: .reading, report: .object([:]))
      }
      if cannotRead, isFolder {
        return ImportAnswer(
          id: id, kind: .folder, state: .failed,
          report: .object(["details": .object(["reason": .string("closed")])]))
      }
      let count = { (number: Int) in JSONValue.integer(Int64(number)) }
      return ImportAnswer(
        id: id, kind: .folder, state: .ready,
        report: .object([
          "found": .object([
            "bots": count(bots.count), "known": count(known.count), "tasks": count(tasks.count),
            "routines": count(routines.count), "conversations": count(conversations?.count ?? 0),
            "notRead": count(2),
          ]),
          "items": .array([
            Self.skipped(".env", "sensitive_path"), Self.skipped("cache.db", "binary"),
          ]),
        ]))
    }
    private static func skipped(_ source: String, _ reason: String) -> JSONValue {
      .object([
        "source": .string(source), "outcome": .string("skipped"), "reason": .string(reason),
        "notes": .array([]),
      ])
    }

    func list(_ id: String, after: Int) -> ImportList {
      let end = min(after + page, known.count)
      return ImportList(
        importId: id, state: .ready, kept: taken, known: Array(known[min(after, end)..<end]),
        next: end < known.count ? "\(end)" : nil, conversations: after == 0 ? conversations : nil,
        bots: after == 0 ? bots : [],
        tasks: after == 0 ? tasks : [], routines: after == 0 ? routines : [], people: [])
    }

    /// Nil: one of them is answered by itself, and nothing is kept.
    mutating func keep(_ ids: [ProposalId]) -> Int? {
      let lines = known.filter { ids.contains($0.proposalId) }
      guard lines.count == ids.count,
        lines.allSatisfy({ $0.sensitive != true && $0.contradicts == nil })
      else { return nil }
      kept.append(ids)
      known.removeAll { ids.contains($0.proposalId) }
      taken += ids.count
      return ids.count
    }

    /// A second import of the same folder. While `isSlow` it does not come to its end.
    mutating func keepChats() -> String? {
      guard let chats = conversations else { return nil }
      if [.open, .failed].contains(chats.state) {
        conversations?.state = isSlow ? .reading : .kept
        conversations?.importId = "imp_chats"
        conversations?.kept = chats.count
      }
      return conversations?.importId
    }

    mutating func stop() { stopped = true }

    mutating func resolve(_ id: ProposalId, _ state: ImportedState) {
      if known.contains(where: { $0.proposalId == id }), state == .accepted { taken += 1 }
      known.removeAll { $0.proposalId == id }
      for index in bots.indices where bots[index].proposalId == id {
        bots[index].state = state
        for one in routines.indices { routines[one].waitsFor = nil }
      }
      for index in tasks.indices where tasks[index].proposalId == id { tasks[index].state = state }
      for index in routines.indices where routines[index].proposalId == id {
        routines[index].state = state
      }
    }
  }

  extension FakeDaemon {
    func answerImports(
      _ method: String, _ words: [String], _ fields: JSONObject, after: Int?
    ) throws -> Data {
      switch (method, words.count, words.last ?? "") {
      case ("POST", 1, _):
        guard case .object(let input)? = fields["input"], fields["kind"] == .string("folder") else {
          throw refusal(.invalidArgument)
        }
        return try json(ImportStarted(importId: imports.begin(input)))
      case ("GET", 2, let id):
        guard let now = imports.now(id) else { throw refusal(.notFound) }
        return try json(now)
      case ("GET", 3, "list"): return try json(imports.list(words[1], after: after ?? 0))
      case ("POST", 3, "keep"):
        guard case .array(let ids)? = fields["proposalIds"] else {
          throw refusal(.invalidArgument)
        }
        let asked = ids.compactMap { if case .string(let id) = $0 { id } else { nil } }
        guard asked.count <= 100, let kept = imports.keep(asked) else { throw refusal(.conflict) }
        guard fields["conversations"] == .bool(true) else {
          return try json(ImportKept(kept: kept))
        }
        guard let by = imports.keepChats() else { throw refusal(.notFound) }
        return try json(ImportKept(kept: kept, importId: by))
      case ("POST", 3, "stop"):
        imports.stop()
        return try json(ImportStarted(importId: words[1]))
      default: throw refusal(.notFound)
      }
    }

    /// The yes or the no to one thing of an import. A bot needs the face of the owner.
    func answerImported(
      _ id: ProposalId, _ fields: JSONObject, by device: DeviceId
    ) throws -> Data {
      let accepts = fields["decision"] == .string("accept")
      if accepts, let bot = imports.waiting.first(where: { $0.id == id }) {
        guard fields["authority"] != nil else { throw refusal(.needsApproval) }
        guard case .proposal(let signed) = try owner(fields, [.proposal], device),
          signed.proposalId == id, signed.diffDigest == sha256Hex(bot.diff)
        else { throw refusal(.approvalMismatch) }
      }
      let line = imports.known.first { $0.proposalId == id }
      guard !accepts || line?.contradicts == nil || fields["confirmReplace"] == .bool(true) else {
        throw refusal(.conflict)
      }
      imports.resolve(id, accepts ? .accepted : .rejected)
      return try json(["ok": true])
    }
  }
#endif
