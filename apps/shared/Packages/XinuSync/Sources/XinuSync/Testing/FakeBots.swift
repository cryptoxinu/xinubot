#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// The bots that ship, and a new one until the owner has signed it. It writes the text of `daemon/src/bots/new-bot.ts`.
  public struct FakeBots: Sendable {
    public var starters: [StarterBot] = [
      FakeBots.starter(
        "bot-designer", "Interviews you and proposes a new bot, or a change to one", "gem pink"),
      FakeBots.starter(
        "chief-of-staff", "Keeps the day in order, passes requests to the right bot and follows up",
        "egg tangerine"),
      FakeBots.starter(
        "fundraising", "Keeps the investor pipeline current and prepares each contact",
        "bloom leaf", "work"),
      FakeBots.starter(
        "life-admin", "Handles personal mail, renewals, appointments and errands", "clover honey",
        "personal"),
      FakeBots.starter(
        "research", "Answers questions with sources and says what is not confirmed", "hex berry"),
      FakeBots.starter(
        "travel", "Turns bookings into trips and warns about gaps and deadlines", "drop teal",
        "personal"),
      FakeBots.starter(
        "work-comms", "Handles work mail, chat and first messages to new people", "pebble sky",
        "work"),
    ]
    /// The one wish that waits.
    public internal(set) var waiting: ProposalRecord?
    fileprivate var bot: BotRecord?
    /// What every link to a shared bot holds here, and how large a file of the owner's own bot is for a link.
    public var shared = FakeBots.airfare
    public var fitsNoLink = false

    public init() {}

    /// A bot as a friend of the owner would share it.
    public static let airfare = SharedBot(
      name: "Airfare Searcher", role: "Finds good fares and says when to book",
      look: BotLook(shape: "drop", colour: "sky"),
      instructions: "Look for fares on the days that I name. Say what each one leaves out.",
      model: "anthropic/claude-opus-5-6",
      starters: ["Find a weekend in Lisbon in May", "Watch the fare to Oslo"],
      tools: ["browser", "reminders"],
      skills: [SharedBotSkill(name: "compare-fares", text: "Compare the price with one bag.")],
      routines: [
        SharedBotRoutine(
          name: "Weekly fares", when: "Each Monday at 08:00", prompt: "Look at the watched fares.")
      ])
    /// The link of it. Its signs hold nothing, as no daemon is there to read them.
    public static let link = "xinu://share/bot/AXNoYXJlZC1ib3Q"

    private static func starter(
      _ slug: Slug, _ role: String, _ look: String, _ space: Slug? = nil
    ) -> StarterBot {
      let name = slug.replacing("-", with: " ")
      let look = look.split(separator: " ").map(String.init)
      return StarterBot(
        slug: slug, name: name.prefix(1).uppercased() + name.dropFirst(), role: role,
        look: BotLook(shape: look[0], colour: look[1]), spaces: [space].compactMap(\.self))
    }

    /// The folder of a new bot as one change, with a routine when it began as a starter.
    fileprivate static func text(_ slug: Slug, _ wish: NewBotRequest, _ from: StarterBot?) -> String
    {
      let tools =
        from == nil
        ? ["browser", "calendar", "draft_message", "files_write", "mail", "reminders", "schedule"]
        : ["browser", "calendar", "draft_message", "mail"]
      let list = { (all: [String]) in "[" + all.map { "\"\($0)\"" }.joined(separator: ",") + "]" }
      let job = wish.job ?? ""
      let soul = [
        from.map { "# \($0.name)\n\n\($0.role)." },
        from == nil || job.isEmpty ? nil : "## What the owner asked for",
        job.isEmpty ? nil : job,
      ].compactMap(\.self).joined(separator: "\n\n")
      let root = "bots/\(slug)"
      let picture = wish.look.picture.map { "\n  picture: \($0)" } ?? ""
      var files = [
        (
          "\(root)/BOT.yaml",
          "name: \(wish.name)\nlook:\n  shape: \(wish.look.shape)\n  colour: \(wish.look.colour)\(picture)"
        ),
        ("\(root)/SOUL.md", soul),
      ]
      if from != nil { files.insert(("\(root)/automations/weekly/automation.json", "{}"), at: 1) }
      let folder = files.map { path, text in
        let lines = text.components(separatedBy: "\n")
        return "--- /dev/null\n+++ \(path)\n@@ -0,0 +1,\(lines.count) @@\n"
          + lines.map { "+\($0)\n" }.joined()
      }
      return """
        A new bot: \(slug)
        Its name: \(wish.name)
        bot_permission \(slug).spaces: not set -> \(list(wish.spaces)) (loosens)
        bot_permission \(slug).tools.allow: not set -> \(list(tools)) (loosens)

        \(folder.joined())
        """
    }
  }

  extension FakeDaemon {
    func wish(_ wish: NewBotRequest) throws -> Data {
      let isTaken = { (name: String) in
        self.bots.contains { $0.name.lowercased() == name.lowercased() }
      }
      guard !isTaken(wish.name) else {
        let free = (2...).lazy.map { "\(wish.name) \($0)" }.first { !isTaken($0) } ?? ""
        throw refusal(
          .conflict,
          [
            "reason": .string("name_in_use"), "field": .string("name"), "proposed": .string(free),
          ])
      }
      let starter = newBots.starters.first { $0.slug == wish.starter }
      guard starter != nil || wish.job?.isEmpty == false, let space = wish.spaces.first else {
        throw refusal(.invalidArgument, ["field": .string("job")])
      }
      let slug = wish.name.lowercased().replacing(" ", with: "-")
      if let last = newBots.waiting { putAway(last) }
      let new = ProposalRecord(
        id: id("prp"), kind: .bot, target: "bots/\(slug)",
        diff: FakeBots.text(slug, wish, starter), origin: .owner, source: .object([:]),
        tainted: false, state: .open, createdAt: now().millis)
      newBots.waiting = new
      newBots.bot = BotRecord(
        slug: slug, name: wish.name, state: .active, primary: false, spaces: wish.spaces,
        look: BotLook(shape: wish.look.shape, colour: wish.look.colour, picture: wish.look.picture))
      // It stands in a talk of its space, as everything that waits.
      if let talk = threads.first(where: { $0.space == space && $0.archivedAt == nil }) {
        add(
          card: CardRecord(
            id: id("crd"), threadId: talk.id, state: .open, createdBy: .engine,
            body: .proposal(
              ProposalCard(
                proposalId: new.id, diff: new.diff, contradicts: nil,
                oneLine: "A new bot: \(wish.name)"))))
      }
      return try json(NewBotAnswer(slug: slug, proposal: new))
    }

    /// What goes to somebody else. The names of what stays are those of the daemon.
    func share(_ slug: Slug) throws -> Data {
      guard let bot = bots.first(where: { $0.slug == slug }) else { throw refusal(.notFound) }
      var out = newBots.shared
      out.name = bot.name
      // Its picture stays here. A bot without a look of its own goes with the one that is there.
      if let look = bot.look { out.look = BotLook(shape: look.shape, colour: look.colour) }
      return try json(
        BotShareAnswer(
          bot: out, link: newBots.fitsNoLink ? nil : FakeBots.link, file: "{}\n",
          fileName: "\(bot.name).xinubot", leftOut: ["Its memory", "1 private link"]))
    }

    private func read(shared text: String) throws -> SharedBot {
      guard text.contains(FakeBots.link) || text.hasPrefix("{") else {
        throw refusal(
          .invalidArgument, ["field": .string("text"), "reason": .string("no_link")])
      }
      return newBots.shared
    }

    func preview(shared asked: SharedBotPreviewRequest) throws -> Data {
      try json(
        SharedBotPreviewAnswer(
          bot: read(shared: asked.text),
          warnings: ["Somebody else wrote this bot. Read what it is told before you add it."]))
    }

    /// The same change as for a bot of the owner's own. Without a name of the owner's a taken one gets a number.
    func add(shared asked: SharedBotAddRequest) throws -> Data {
      let bot = try read(shared: asked.text)
      let taken = Set(bots.map { $0.name.lowercased() })
      let free =
        taken.contains(bot.name.lowercased())
        ? (2...).lazy.map { "\(bot.name) \($0)" }.first { !taken.contains($0.lowercased()) } : nil
      return try wish(
        NewBotRequest(
          clientOpId: asked.clientOpId, name: asked.name ?? free ?? bot.name,
          job: bot.instructions,
          look: NewBotLook(shape: bot.look.shape, colour: bot.look.colour), spaces: asked.spaces))
    }

    /// The yes or the no of the owner to the one that waits.
    func makeBot(_ fields: JSONObject, by device: DeviceId) throws -> Data {
      guard var asked = newBots.waiting, let bot = newBots.bot else { throw refusal(.notFound) }
      if fields["decision"] == .string("accept") {
        guard fields["authority"] != nil else { throw refusal(.needsApproval) }
        guard case .proposal(let signed) = try owner(fields, [.proposal], device),
          signed.proposalId == asked.id, signed.diffDigest == sha256Hex(asked.diff)
        else { throw refusal(.approvalMismatch) }
        asked.state = .accepted
        bots.append(bot)
        append(
          .botChanged(HomeChanged(bot: bot.slug, path: "bots/\(bot.slug)/BOT.yaml", commit: "c1")),
          in: nil)
      } else {
        asked.state = .rejected
      }
      putAway(asked, by: device)
      return try json(ProposalResolveAnswer(proposal: asked))
    }

    private func putAway(_ asked: ProposalRecord, by device: DeviceId = "") {
      newBots.waiting = nil
      for card in cards where card.state == .open {
        if case .proposal(let body) = card.body, body.proposalId == asked.id {
          resolve(card.id, by: device)
        }
      }
    }
  }

  /// What the daemon in the process says of one bot, and how one is put away, as `daemon/src/gateway/routes/bots.ts`.
  extension FakeDaemon {
    /// The model for writing, which costs more and is offered to a bot that talks with another one.
    static let stronger: JSONObject = [
      "provider": .string("anthropic"), "model": .string("claude-fable-5-2"),
    ]

    private func place(of slug: Slug) throws -> Int {
      guard let place = bots.firstIndex(where: { $0.slug == slug }) else {
        throw refusal(.notFound)
      }
      return place
    }

    func botPage(_ slug: Slug) throws -> Data {
      let bot = bots[try place(of: slug)]
      let values = home.file(HomePath.settings(slug))?.data
      let role: JSONValue? = if case .object(let fields)? = values { fields["role"] } else { nil }
      let count = { (n: Int) in JSONValue.integer(Int64(n)) }
      return try json(
        [
          "bot": try JSONDecoder().decode(JSONValue.self, from: json(bot)),
          "role": role ?? .string(""),
          "rights": .object([
            "spaces": right("spaces", of: slug, else: .array(bot.spaces.map(JSONValue.string))),
            "primary": .bool(bot.primary), "mode": right("mode", of: slug, else: .string("ask")),
            "allow": bot.primary ? .null : .array([]),
            "pinned": .array([]), "peers": .array([]),
          ]),
          "counts": .object([
            "facts": count(memory.things.count), "automations": count(bot.primary ? 2 : 1),
            "threads": count(threads.count { $0.bot == slug }),
          ]),
          "text": .string(home.files[HomePath.settings(slug)] ?? ""), "pending": .array([]),
          "files": .array([]), "models": .object([:]),
        ] as JSONObject)
    }

    func modelPage(of slug: Slug) throws -> Data {
      _ = try place(of: slug)
      let own = botModels[slug]
      var page: JSONObject = [
        "current": own.map(JSONValue.object) ?? .null,
        "resolved": .object([
          "why": .string(
            own == nil
              ? "Claude Opus 5.6 answers. It is the first that you chose for every bot."
              : "Claude Fable 5.2 answers. You chose it for this bot.")
        ]),
      ]
      if own == nil {
        page["stronger"] = .object(
          Self.stronger.merging(["extraDayMicro": .integer(1_400_000)]) { $1 })
      }
      return try json(page)
    }

    public func choose(model fields: JSONObject) throws -> Data {
      guard fields["scope"] == .string("bot"), case .string(let slug)? = fields["id"] else {
        throw refusal(.unsupported)
      }
      _ = try place(of: slug)
      if case .object(let choice)? = fields["choice"] {
        botModels[slug] = choice
      } else {
        botModels[slug] = nil
      }
      tell(of: slug, "BOT.yaml")
      return try json(["changeId": JSONValue.string(id("chg"))])
    }

    /// Nil for a route that is not one of these. The first bot stays.
    func change(bot words: [String], _ fields: JSONObject) throws -> Data? {
      guard words.count == 2 || words.last == "archive" else { return nil }
      let slug = words[1]
      let at = try place(of: slug)
      if words.count == 3 {
        guard case .bool(let archived)? = fields["archived"] else {
          throw refusal(.invalidArgument)
        }
        try requireOther(bots[at], archived)
        bots[at].state = archived ? .archived : .active
      } else {
        try requireOther(bots[at], true)
        bots.remove(at: at)
      }
      let commit = tell(of: slug, "BOT.yaml")
      guard words.count == 2 else {
        return try json(ArchiveAnswer(commit: commit, changeId: id("chg")))
      }
      let shared = fields["keepKnowledge"] == .bool(true) ? memory.things.count : 0
      return try json(
        BotRemoveAnswer(commit: commit, changeId: id("chg"), shared: shared, proposed: 0))
    }

    private func requireOther(_ bot: BotRecord, _ leaves: Bool) throws {
      if leaves, bot.primary { throw refusal(.conflict, ["reason": .string("primary")]) }
    }

    @discardableResult
    private func tell(of slug: Slug, _ file: String) -> String {
      let commit = id("commit")
      append(
        .botChanged(HomeChanged(bot: slug, path: "bots/\(slug)/\(file)", commit: commit)), in: nil)
      return commit
    }
  }
#endif
