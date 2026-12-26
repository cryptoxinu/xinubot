#if DEBUG
  import Foundation
  import XinuProtocol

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
            "facts": count(facts.count), "automations": count(bot.primary ? 2 : 1),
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

    func choose(model fields: JSONObject) throws -> Data {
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
      let shared = fields["keepKnowledge"] == .bool(true) ? facts.count : 0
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
