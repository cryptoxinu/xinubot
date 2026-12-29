#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// Five bots and what they talked about lately.
  struct DemoTalks: Sendable {
    let daemon: FakeDaemon
    let now = SampleTime.now()

    init(_ daemon: FakeDaemon) { self.daemon = daemon }

    private static let bots = [
      DemoScenes.bot("poppy", "Poppy", "egg", "tomato", primary: true, ["personal", "work"]),
      DemoScenes.bot("post", "Post", "block", "sky"),
      DemoScenes.bot("atlas", "Atlas", "drop", "teal"),
      DemoScenes.bot("ledger", "Ledger", "hex", "leaf", ["work"]),
      DemoScenes.bot("scout", "Scout", "bean", "cocoa", ["work"]),
    ]

    /// One talk that is being filled.
    private struct Talk {
      let id: ThreadId
      let daemon: FakeDaemon
      let start: Date

      @discardableResult
      func say(
        _ minute: Double, _ role: MessageRecord.Role, _ text: String, _ receipts: ReceiptBlock...
      ) async -> MessageId {
        let date = start + minute * 60
        let message = await daemon.id("msg", at: date)
        await daemon.add(
          message: MessageRecord(
            id: message, threadId: id, role: role,
            source: role == .owner ? .owner : .bot,
            blocks: [
              .text(TextBlock(text: text, inputKind: role == .owner ? .typed : nil))
            ] + receipts.map { .receipt($0) }, origin: role == .owner ? .owner : .agent,
            createdAt: date.millis))
        return message
      }

      func show(
        _ minute: Double, _ samples: Samples, _ body: CardRecord.Body, state: CardState = .open
      ) async {
        var samples = samples
        samples.thread = id
        let id = await daemon.id("crd", at: start + minute * 60)
        await daemon.add(card: samples.card(body, id: id, state: state))
        // An approval is asked for by a run, which waits for it.
        if case .approval = body {
          await daemon.run(Samples.run, .needsOwner, needs: .approval, in: self.id)
        }
      }
    }

    private func talk(
      _ bot: Slug, _ title: String, space: Slug = "personal", hoursAgo: Double,
      labels: Labels = Labels(spaces: [], private: false, untrusted: false, privateSources: [])
    ) async -> Talk {
      let start = now - hoursAgo * 3600
      let id = await daemon.id("thr", at: start)
      await daemon.add(
        thread: ThreadRecord(
          id: id, bot: bot, space: space, title: title, sessionNo: 1, labels: labels,
          createdAt: start.millis))
      return Talk(id: id, daemon: daemon, start: start)
    }

    private func prepare() async {
      await daemon.turn { [now] in
        $0.bots = Self.bots
        $0.home = DemoHome.files(Self.bots, now: now)
      }
      await daemon.keep(Samples.fileData)
    }

    /// What the bots know. The first of it was said in a talk that is there.
    func know() async {
      await daemon.turn { [now] daemon in
        daemon.memory.things = Samples.known(now: now)
        daemon.ways.answers["personal"] = FakeWays.sample(now: now)
        daemon.ways.talksIn = daemon.threads.first { $0.space == "personal" }?.id
        daemon.people.persons = Samples.people
        daemon.people.others = Samples.others
        guard let trip = daemon.threads.first(where: { $0.bot == "atlas" }),
          let said = daemon.messages.first(where: { $0.threadId == trip.id && $0.role == .owner })
        else { return }
        (daemon.memory.things[0].source, daemon.memory.things[0].threadId) = (said.id, trip.id)
        daemon.memory.said = [
          [
            "ref": .string(said.id), "threadId": .string(trip.id), "bot": .string(trip.bot),
            "title": .string(trip.title),
            "text": .string("Four days in Lisbon in May. No peanuts on the plane, please."),
            "at": .integer(Int64(said.createdAt)),
          ]
        ]
      }
    }

    /// The first bot, before anybody said a word to it.
    func begin() async { await daemon.turn { $0.bots = [Self.bots[0]] } }

    func fill() async {
      await prepare()
      let samples = Samples(now: now)

      let numbers = await talk("ledger", "Costs in April", space: "work", hoursAgo: 74)
      await numbers.say(0, .owner, "What did we spend on travel in April?")
      await numbers.say(
        1, .bot,
        "**€1,284** in total, a little less than in March.\n\n| | April | March |\n|---|---:|---:|\n| Trains | €412 | €390 |\n| Hotels | €736 | €811 |\n| Other | €136 | €148 |\n\nThe largest single item is the hotel on the 9th."
      )

      let code = await talk("scout", "Colours of the poster", space: "work", hoursAgo: 27)
      await code.say(0, .owner, "Can you give me the three colours as CSS?")
      await code.say(
        1, .bot,
        "Here they are:\n\n```css\n--sea: #0F7F8C;\n--sand: #E9D8B4;\n--ink: #1D2430;\n```\n\nThe sand works only as a background."
      )

      let trip = await talk("atlas", "Lisbon in May", hoursAgo: 5)
      await trip.say(0, .owner, "Four days in Lisbon in May. What do we have so far?")
      await trip.say(1, .bot, "The flight and the room are booked. One thing is still open.")
      await trip.show(1.1, samples, Samples.trip)
      await trip.say(
        2, .owner, "And places to stay near the harbour, in case the room falls through?")
      await trip.show(3, samples, Samples.table)
      await trip.show(3.1, samples, Samples.file)

      let letter = await talk(
        "post", "Answer to the pension", hoursAgo: 1.2,
        labels: Labels(spaces: ["personal"], private: true, untrusted: true, privateSources: []))
      await letter.say(0, .owner, "Say yes to Mara for the 14th, and ask how long we can cancel.")
      await letter.say(1, .bot, "I kept it short. Have a look before it goes.")
      await letter.show(1.1, samples, Samples.draft())

      let day = await talk("poppy", "Friday", hoursAgo: 0.4)
      await day.say(
        0, .owner, "Dinner with Mara on Friday at half past seven. Put it in my calendar?")
      await day.say(
        1, .bot,
        "Friday evening is free. I would take the garden room:\n\n- **19:30 to 21:30**, so you still get the last boat\n- the [house rules](https://pension-alder.example/rules) say no dogs"
      )
      await day.show(1.1, samples, samples.approval())
      await day.show(2, samples, Samples.question)

      for (talk, isRead) in [(numbers, true), (code, true), (trip, true)] where isRead {
        await daemon.store("read:\(talk.id)", .object(["seq": .integer(1000)]), "dev_2")
      }
      await daemon.store(
        "roster",
        .object([
          "sections": .array([]), "pinned": .array([.string("poppy")]), "hidden": .array([]),
        ]
        ),
        "dev_2")
    }

    // MARK: What a bot was taught

    private static let search = TaskNote(
      bot: "atlas", name: "trip-search", title: "Trip search",
      when: "When you give me a place and dates", version: "", madeBy: .owner, learntAt: 0, used: 2,
      lines: [
        TaskLine(id: "where:larkwing", part: .where, text: "Award seats at Larkwing"),
        TaskLine(id: "where:farefinch", part: .where, text: "Fares on Farefinch"),
        TaskLine(
          id: "where:rondo", part: .where, text: "Cars at Rondo and Kestrel with your codes"),
        TaskLine(id: "step:1", part: .step, text: "Compare it all and tell you what's best"),
        TaskLine(id: "asks:place", part: .asks, text: "A place"),
        TaskLine(id: "asks:dates", part: .asks, text: "Dates"),
      ], earlier: [])
    private static let receipts = TaskNote(
      bot: "atlas", name: "trip-receipts", title: "Trip receipts", when: "After a trip",
      version: "",
      madeBy: .bot, learntAt: 0, used: 6,
      lines: [
        TaskLine(id: "where:mail", part: .where, text: "The receipts in your mail")
      ], earlier: [])

    /// A trip search that was taught in two messages and changed once, with the lines under each answer.
    func teach() async {
      await prepare()
      let talk = await talk("atlas", "Trips", hoursAgo: 0.5)
      var search = Self.search
      search.learntAt = talk.start.millis
      var receipts = Self.receipts
      receipts.learntAt = (now - 40 * 24 * 3600).millis
      await daemon.keep(receipts, "As it was picked up", at: now - 40 * 24 * 3600)
      let first = await daemon.keep(search, "As you first said it", at: talk.start)
      let added = (talk.start + 120).millis
      search.lines.insert(
        TaskLine(id: "rule:1", part: .rule, text: "Skip basic economy", addedAt: added), at: 4)
      let second = await daemon.keep(
        search, "Skip basic economy added", at: Date(millis: added))

      await talk.say(
        0, .owner,
        "When I give you a place and dates, search the trip the way I do. Award seats at Larkwing, fares on Farefinch, cars at Rondo and Kestrel with my codes. Compare it all and tell me what’s best."
      )
      await talk.say(
        1, .bot,
        "Learnt as **Trip search**: award seats at Larkwing, fares on Farefinch, cars at Rondo and Kestrel with your codes, then one pick. Give me a place and dates.",
        ReceiptBlock(
          change: .learnt, version: first, task: "trip-search", title: "Trip search", lines: []))
      await talk.say(2, .owner, "Always skip basic economy.")
      await talk.say(
        2.1, .bot, "Done. No basic economy from now on.",
        ReceiptBlock(
          change: .changed, version: second, task: "trip-search", title: "Trip search", lines: []))
    }

    /// The three quiet lines whose tap is not of a task, each under the answer that code gives.
    func receipts() async {
      await prepare()
      let talk = await talk("atlas", "Trips", hoursAgo: 0.5)
      let new = await talk.say(0, .owner, "My new password for point.me is in the vault now.")
      await talk.say(
        0.1, .bot, "Your password for point.me was replaced.",
        ReceiptBlock(change: .replaced, item: "itm_1", messageId: new, lines: []))
      let theirs = await talk.say(1, .owner, "Tom: the password for Farefinch has changed.")
      await talk.say(
        1.1, .bot, "What Tom said gives another password for Farefinch. I kept yours.",
        ReceiptBlock(change: .offered, item: "itm_2", messageId: theirs, lines: []))
      let rule = await talk.say(2, .owner, "All of you, always answer in Spanish.")
      await talk.say(
        2.1, .bot, "Done. For every bot from now on: answer in Spanish. Mara keeps its own rule.",
        ReceiptBlock(change: .rule, version: "rule-1", lines: []),
        ReceiptBlock(change: .keptOwn, version: "rule-1", messageId: rule, lines: []))
    }

    /// The table is shown in one talk, and the owner said the last change in another.
    func tracker() async {
      await prepare()
      let said = await talk("atlas", "The call with Alder", hoursAgo: 2)
      await said.say(0, .owner, "Alder wants to meet. Send them the deck.")
      let shown = await talk("poppy", "Deals", hoursAgo: 0.5)
      await shown.say(0, .owner, "Show me the deals.")
      let samples = Samples(now: now)
      await shown.show(1, samples, Samples.pipeline)
      await shown.show(2, samples, Samples.offered())
      for record in Samples.records {
        await daemon.keep(Samples.history(record, said: said.id, at: said.start.millis))
      }
      let trip = await talk("atlas", "Lisbon in May", hoursAgo: 1)
      await trip.say(0, .owner, "What do we have for Lisbon so far?")
      await trip.show(1, samples, Samples.placedTrip)
      await daemon.keep(Samples.deals)
      await daemon.keep(Samples.journey)
    }

    func figures() async {
      await prepare()
      let work = await talk("poppy", "Quarterly figures", space: "work", hoursAgo: 0.5)
      await work.say(0, .bot, "A newer mail gives a different figure for the quarter.")
      await daemon.offerCorrection(in: work.id)
    }

    func show(_ kind: CardKind, all: Bool) async {
      await prepare()
      var samples = Samples(now: now)
      let talk = await talk("poppy", "Cards", hoursAgo: 0.1)
      samples.thread = talk.id
      let known = CardKind.known.contains(kind)
      let cards =
        known
        ? samples.fixtures(kind).map(\.card)
        : [samples.card(.unknown(kind.rawValue, .object(["text": .string("Approve")])))]
      if kind == .view {
        await daemon.show(Samples.shown(), card: cards[0].id, in: talk.id)
      }
      for (index, card) in cards.prefix(all ? cards.count : 1).enumerated() {
        await talk.show(Double(index) / 10, samples, card.body, state: card.state)
      }
    }
  }
#endif
