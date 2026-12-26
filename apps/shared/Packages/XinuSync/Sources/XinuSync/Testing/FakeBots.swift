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

    public init() {}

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
      var files = [
        (
          "\(root)/BOT.yaml",
          "name: \(wish.name)\nlook:\n  shape: \(wish.look.shape)\n  colour: \(wish.look.colour)"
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
        look: BotLook(shape: wish.look.shape, colour: wish.look.colour))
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
#endif
