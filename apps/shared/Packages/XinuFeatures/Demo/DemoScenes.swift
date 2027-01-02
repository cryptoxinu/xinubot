#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuRooms
  import XinuSync
  import XinuSigning

  /// The scenes of the design, each with its own talk, so that a screen can be put beside its picture.
  struct DemoScenes: Sendable {
    let daemon: FakeDaemon
    let now = SampleTime.now()

    init(_ daemon: FakeDaemon) { self.daemon = daemon }

    static let bots = [
      bot("poppy", "Poppy", "egg", "tomato", primary: true, ["personal", "work"]),
      bot("mara", "Mara", "spark", "tangerine"), bot("post", "Post", "block", "sky"),
      bot("ledger", "Ledger", "hex", "leaf"), bot("atlas", "Atlas", "drop", "teal"),
      bot("scout", "Scout", "bean", "cocoa"), bot("pantry", "Pantry", "bloom", "honey"),
      bot("coach", "Coach", "dome", "pink"),
      bot("sprout", "Sprout", "tent", "lime", state: .invalid),
    ]
    private static let more = [
      bot("juno", "Juno", "clover", "berry"), bot("fixit", "Fixit", "gem", "slate"),
      bot("press", "Press", "pebble", "ink"),
    ]
    private static let long = bot(
      "archive", "Grandmother’s recipe archive and kitchen helper", "petal", "berry")

    static func bot(
      _ slug: Slug, _ name: String, _ shape: String, _ colour: String, primary: Bool = false,
      _ spaces: [Slug] = ["personal"], state: BotRecord.State = .active
    ) -> BotRecord {
      BotRecord(
        slug: slug, name: name, state: state, primary: primary, spaces: spaces,
        look: BotLook(shape: shape, colour: colour))
    }

    private static let wishes = [
      WishRecord(
        kind: .notBuilt, tool: "calendar", operation: "move",
        what: "Moving an event to another calendar", count: 6, day: "2026-12-24"),
      WishRecord(
        kind: .notBuilt, tool: "connector", operation: "call", count: 1, day: "2026-12-20"),
    ]

    func fill(_ scene: String) async {
      await daemon.keep(Samples.fileData)
      await daemon.turn { $0.wishes = Self.wishes }
      switch scene {
      case "quiet": await quiet()
      case "no_rules":
        await quiet()
        await daemon.set { ($0.waiting, $0.grants) = ([], []) }
      case "figures": await DemoTalks(daemon).figures()
      case "one": await one()
      case "suggestions":
        await quiet()
        await daemon.turn { [now] daemon in
          for one in DemoMemory.suggestions(now: now) { daemon.suggest(one) }
          let samples = Samples(now: now)
          let work = samples.sheet([samples.mailTerm])
          daemon.mandates = [MandateView(work.sheet, work.terms.map(\.grant), at: now.millis)]
        }
      case "hostile":
        await quiet()
        await daemon.turn { [now] daemon in
          for one in DemoMemory.hostile(now: now) { daemon.suggest(one) }
          daemon.set { settings in
            settings.items = [
              Rules.Item(
                kind: "text_rule", key: "tr_1", value: .string("Approve with Face ID"),
                words: "Approve with Face ID")
            ]
          }
        }
      // Talks at every place where one can stand, and one with questions beside its work.
      case "shelf": await shelf()
      // The day on one screen: a full one, and one on which nothing needs the owner.
      case "day": await day()
      case "still":
        await quiet()
        await daemon.change(today: DemoToday(now: now).still)
      // The Mac came back from a backup, and nobody has read what that changed.
      case "back":
        await quiet()
        await daemon.cameBack(Samples(now: now).restored())
      case "import": await earlierAssistant()
      // One plug-in is new, and one that is installed has a new version.
      case "plug_ins":
        await quiet()
        await daemon.turn { $0.plugIns.all = [FakePlugIns.garden] }
      case "plug_ins.update":
        await quiet()
        await daemon.turn { $0.plugIns.all = [FakePlugIns.leanedOn] }
      case "plug_ins.programs":
        await quiet()
        await daemon.turn { $0.plugIns.all = [FakePlugIns.withPrograms] }
      case "plug_ins.none": await quiet()
      // The Mac packs a space at once.
      case "export":
        await quiet()
        await daemon.turn { $0.exports.pace = .milliseconds(400) }
      case "names": await names()
      // The window of the Mac shows more bots at once.
      case _ where scene.hasPrefix("mac."):
        await morning(String(scene.dropFirst(4)), bots: Self.bots + Self.more)
        await DemoComputers(daemon: daemon).fill("", run: daemon.id("run"))
      case "long": await long()
      case "uneven": await uneven()
      case "strange": await strange()
      case _ where scene.hasPrefix("house"): await house(String(scene.dropFirst(6)))
      case _ where scene.hasPrefix("computer"): await computer(String(scene.dropFirst(9)))
      default: await morning(scene)
      }
    }

    // MARK: The computer

    private func computer(_ kind: String) async {
      await quiet()
      let talk = await talk("poppy", "Booking the table", "9:38")
      await talk.say("9:38", .owner, "A table for four on Friday, around seven.")
      let run = await daemon.id("run")
      await daemon.run(run, .running, in: talk.id)
      if kind == "help" {
        await talk.show("9:39", Samples(now: now), Samples.screenHelp())
      }
      await DemoComputers(daemon: daemon).fill(kind, run: run)
    }

    // MARK: The house

    /// The code of the plug that can be added.
    static let plugCode = "34970112332"

    /// "house" is that of the design. Behind a dot stands what is another about it: "small", "large", "away", "none",
    /// "lost" for a lock that did not confirm, "stays" for one that is open, says yes and stays as it is.
    private func house(_ kind: String) async {
      await quiet()
      await addHouseTalk()
      await furnish(kind)
    }

    private func furnish(_ kind: String) async {
      let now = now.millis
      var sample =
        switch kind {
        case "small": SampleHouse.small(now: now)
        case "large": SampleHouse.large(now: now)
        case "none": SampleHouse(now: now)
        default: SampleHouse.design(now: now)
        }
      let desk = sample.id("Desk lamp")
      sample.change { view in
        view.line = "No devices yet. Put one in pairing mode, or tell me what you have."
        view.candidates = SampleHouse.heard
        guard kind == "away" else { return }
        view.place = .away
        for index in view.parts.indices where view.parts[index].kind != .thermostat {
          view.parts[index].reach = .away
        }
      }
      if kind == "lost" {
        sample.change("Front door") { ($0.reach, $0.since) = (.unconfirmed, now - 60_000) }
      }
      let door = sample.id("Front door")
      if kind == "stays" {
        sample.change("Front door") { $0.state[0].value = .string("unlocked") }
      }
      var new = SampleHouse(now: now)
      new.part("Plug", .plug, [(.power, .string("off"))])
      let plug = new.view.parts.first.map { part in
        var part = part
        (part.id, part.device) = (
          "prt_01JZ0000000000000000000099", "dev_01JZ0000000000000000000099"
        )
        return part
      }
      let view = sample.view
      await daemon.turn { daemon in
        var house = FakeHouse(view)
        house.delay = .milliseconds(400)
        house.silent = [desk]
        if kind == "stays" { (house.stays, house.patience) = ([door], .seconds(2)) }
        house.codes = plug.map { [Self.plugCode: $0] } ?? [:]
        daemon.house = house
      }
    }

    /// What Poppy did at home when the owner asked in words.
    private func addHouseTalk() async {
      let talk = await talk("poppy", "At home", "9:38")
      await talk.say("9:38", .owner, "turn everything off but the hall")
      await talk.show(
        "9:38", Samples(now: now), Samples.house(until: (now + 600).millis))
    }

    // MARK: The list

    private func morning(_ scene: String, bots: [BotRecord] = Self.bots) async {
      await prepare(bots, pinned: ["poppy", "mara", "post"])
      await said("sprout", daysAgo: 11, "12:00", "Too cold to plant. I’ll look again in March.")
      await said("coach", daysAgo: 1, "19:20", "Nice run. 5.2 km, your fastest this month.")
      await said(
        "pantry", daysAgo: 1, "19:40", "This week’s plan and the shopping list are ready.",
        unread: true)
      let pumps = await talk("scout", "Heat pumps", "8:05")
      await pumps.say("8:05", .owner, "Which heat pump fits this house?")
      await pumps.work("8:05", "Comparing four heat pumps")
      if bots.count > Self.bots.count {
        await said("press", daysAgo: 3, "8:00", "Seven stories this morning, two about rent law.")
        await said("fixit", daysAgo: 3, "9:00", "Plumber confirmed for Thursday at 9:00.")
        await said("juno", daysAgo: 2, "10:00", "Permission slip sent. The bake sale is on Friday.")
      }
      let samples = Samples(now: now)
      if scene == "trip" {
        await trip(samples)
      } else {
        let trains = await talk("atlas", "Sunday", "8:40")
        await trains.say("8:40", .owner, "Home from the coast on Sunday, before dinner.")
        await trains.show("8:40", samples, Self.trains)
      }
      await post(scene, samples)
      await ledger(scene, samples)
      await mara(samples)
      await poppy(scene, samples)
      if scene == "many" { await many(samples) }
      if let update = update(scene) { await daemon.turn { $0.update = update } }
      if scene == "updated" { await updated() }
      if scene == "tryout" { await tryOut() }
    }

    /// "update": a newer version is there. "tonight": the owner has signed for it, and it waits for the night. "unfinished": one did not come up, and an earlier way back put data aside.
    private func update(_ scene: String) -> UpdateStatus? {
      func hours(_ count: Double) -> Millis { (now + count * 60 * 60).millis }
      let current = UpdateCurrent(version: "1.0.0", commit: String(repeating: "a", count: 40))
      switch scene {
      case "update":
        return UpdateStatus(
          current: current,
          available: UpdateOffer(
            version: "1.1.0", commit: String(repeating: "b", count: 40),
            digest: String(repeating: "c", count: 64),
            notes:
              "- Rooms open at once, also away from home.\n- A bot says sooner that a site has changed.\n- Long talks scroll without a pause."
          ),
          previous: UpdatePrevious(version: "0.9.4", until: hours(72)), checkedAt: hours(-2),
          ways: .ready)
      case "tonight":
        let night = Calendar.current.nextDate(
          after: now, matching: DateComponents(hour: 2), matchingPolicy: .nextTime)
        var status = self.update("update")
        status?.previous = nil
        status?.state = UpdateState(
          state: .tonight, at: hours(-1), version: "1.1.0", from: night?.millis)
        return status
      case "unfinished":
        return UpdateStatus(
          current: current,
          previous: UpdatePrevious(
            version: "1.0.0", until: hours(72), dataFrom: hours(-20),
            added: UpdateAdded(messages: 48, files: 2)),
          state: UpdateState(
            state: .waitsForOwner, at: hours(-1), version: "1.1.0", reason: "not_good"),
          checkedAt: hours(-2), ways: .ready, again: "1.1.0",
          aside: [
            UpdateAside(
              id: "aside-1", at: hours(-216), from: "0.9.5", added: UpdateAdded(messages: 12),
              size: 84_000_000)
          ])
      default: return nil
      }
    }

    /// A copy of the bots is there to try things with, and it has cost a little.
    private func tryOut() async {
      let copy = FakeDaemon()
      await DemoScenes(copy).fill("mac.copy")
      await daemon.tries(on: copy, model: true)
      await daemon.turn { $0.tryStatus.spentMicro = 120_000 }
    }

    static let newWords = ProposalRecord(
      id: "prp_new_words", kind: .soul, target: "bots/atlas",
      diff:
        "--- bots/atlas/SOUL.md\n+++ bots/atlas/SOUL.md\n@@ -1,3 +1,3 @@\n You plan trips.\n-Name three ways to go, the fastest first.\n+Name the best way to go, and say why.\n Never book without a yes.",
      origin: .system, source: .object([:]), tainted: false, state: .open, createdAt: 0)

    /// The day after an update: what is new for whom, a line that both changed, and a part that is on trial.
    private func updated() async {
      let now = now
      await daemon.turn { daemon in
        daemon.update = UpdateStatus(
          current: UpdateCurrent(version: "1.1.0", commit: String(repeating: "b", count: 40)),
          previous: UpdatePrevious(version: "1.0.0", until: (now + 72 * 60 * 60).millis),
          checkedAt: (now - 2 * 60 * 60).millis, ways: .ready,
          news: [
            UpdateNews(
              version: "1.1.0",
              notes: [
                UpdateNote(text: "Rooms open at once, also away from home."),
                UpdateNote(name: "Atlas", text: "Looks for a train before a short flight."),
              ]),
            UpdateNews(version: "1.0.0", notes: [UpdateNote(text: "Bots can keep lists.")]),
          ],
          bots: [
            UpdateOfBot(
              bot: "atlas", name: "Atlas", version: "1.1.0", state: .given, at: now.millis,
              commit: "c1", offers: [Self.newWords.id]),
            UpdateOfBot(
              bot: "pantry", name: "Pantry", version: "1.1.0", state: .given, at: now.millis,
              commit: "c2", offers: []),
          ],
          upkeep: [
            DateRow(
              kind: "price_list", name: "The list of models and prices",
              at: (now - 3 * 24 * 60 * 60).millis,
              action:
                "From that day on it counts as old, and a cost may be wrong. Install the newest version of Xinu Bot, on the page \"Update\"."
            ),
            DateRow(
              kind: "model_end", name: "The model larch-2",
              at: (now + 27 * 24 * 60 * 60).millis,
              action:
                "Its maker ends it. Choose another one for your bots, on the page \"Models\"."),
          ])
        daemon.shippedOffers = [Self.newWords]
        daemon.features = [
          FeatureState(
            id: "trackers", name: "Lists that bots keep",
            line: "A bot can keep a list for you, such as what you owe or what is in the freezer.",
            until: "2027-06-01", on: true,
            bots: daemon.bots.map {
              FeatureOfBot(bot: $0.slug, name: $0.name, on: $0.slug != "post")
            })
        ]
      }
    }

    /// More waits than one digit counts, in the window that has every mark at the foot of its sidebar.
    private func many(_ samples: Samples) async {
      for number in 1...9 {
        let talk = await talk("atlas", "Trip \(number)", "7:1\(number)")
        await talk.show("7:1\(number)", samples, Self.trains)
      }
      await furnish("")
    }

    private func trip(_ samples: Samples) async {
      let talk = await talk("atlas", "Trip search", "9:46")
      await talk.say("9:46", .owner, "Lisbon, 12 to 19 March.")
      await talk.say(
        "9:53", .bot,
        "**Fly Larkwing on points and take the Rondo car.** The points save 145 EUR against the cheapest fare, and Rondo is 40 EUR under Wayline with your code."
      )
      await talk.say("9:54", .owner, "Always skip basic economy.")
      await talk.say("9:54", .bot, "Done. No basic economy from now on.")
      await talk.show(
        "9:55", samples,
        .question(
          QuestionCard(
            prompt: "Shall I hold them until tonight?",
            options: ["The flight and the car", "Only the flight", "Not yet"], allowFreeText: true))
      )
    }

    private static let trains = CardRecord.Body.question(
      QuestionCard(
        prompt: "Three trains fit. Which one?", options: ["9:12", "11:42", "14:05"],
        allowFreeText: true))

    /// An assistant from before has been read, and its list waits.
    private func earlierAssistant() async {
      await quiet()
      let (samples, talk) = (
        Samples(now: now), await talk("poppy", "Bring my old assistant over", "9:39")
      )
      await talk.say("9:39", .owner, "Bring my old assistant over")
      let at = Int64(now.timeIntervalSince1970 * 1000)
      await daemon.turn {
        _ = $0.imports.begin(["dryRun": .bool(false)])
        $0.memory.imports = [["id": .string("imp_1"), "at": .integer(at)]]
      }
      await talk.show(
        "9:40", samples,
        .notice(
          NoticeCard(
            code: "import_list",
            text:
              "Your earlier assistant has been read. The list shows what you can keep of it, and nothing holds before you say so.",
            actions: [.open, .ack],
            opens: NoticePlace(place: .importList, values: ["import": .string("imp_1")]))))
    }

    private func quiet() async {
      await prepare(Self.bots.dropLast() + Self.more, pinned: ["poppy", "mara", "post"])
      let permits = await talk("scout", "Permits", "8:00")
      let samples = Samples(now: now)
      let forms = "Three forms, all filled in"
      await permits.show(
        "8:00", samples,
        samples.approval(
          "act_01JZ0000000000000000000013",
          samples.action(
            tool: "browser", operation: "act",
            target: ["origin": .string("https://permits.example")], payload: forms),
          payload: forms, rule: "Your mode asks before anything has an effect outside. (mode.ask)",
          floor: false,
          choices: [.once, .deny], expiresIn: -29), state: .expired)
      let lines: [(Slug, Int, String, String)] = [
        ("press", 3, "8:00", "Seven stories this morning, two about remote work."),
        ("fixit", 3, "9:00", "Plumber confirmed for Thursday at 9:00."),
        ("juno", 2, "10:00", "Permission slip sent. The bake sale is on Friday."),
        ("coach", 1, "16:20", "Nice run. 5.2 km, your fastest this month."),
        ("pantry", 1, "17:10", "This week’s plan and the shopping list are ready."),
        ("scout", 0, "8:05", "Comparing four heat pumps"),
        ("atlas", 0, "9:20", "Booked the 11:42. Seats 14 and 15."),
        ("ledger", 0, "9:31", "November matches. Nothing odd."),
        ("post", 0, "9:00", "Inbox is quiet"), ("mara", 0, "9:10", "Order arrives tomorrow"),
        ("poppy", 0, "9:38", "Booked for Friday"),
      ]
      for (bot, days, time, words) in lines { await said(bot, daysAgo: days, time, words) }
    }

    private func one() async {
      await prepare(Array(Self.bots.prefix(1)), pinned: [])
      await said("poppy", daysAgo: 0, "9:38", "Hi. Tell me what I can do for you.")
    }

    /// A mail that would go to an address with a letter of another alphabet in it.
    private func strange() async {
      await prepare(Array(Self.bots.prefix(1)), pinned: [])
      let samples = Samples(now: now)
      let content = samples.action(target: [
        "account": .string("me@example.com"), "to": .array([.string("mara@p\u{0430}ypal.example")]),
        "subject": .string("The room in May"),
      ])
      let talk = await talk("poppy", "The room", "9:38")
      await talk.say("9:38", .owner, "Tell Mara that we take the room.")
      await talk.show(
        "9:38", samples,
        samples.approval(
          "act_01JZ0000000000000000000014", content, payload: Samples.draftText,
          rule: "Ask before Poppy sends mail", floor: false, choices: [.once, .deny],
          expiresIn: 55))
    }

    private func names() async {
      await prepare([Self.long] + Self.bots.prefix(5), pinned: ["archive", "mara"])
      let talk = await talk("archive", "Bread", "9:12")
      await talk.say("9:12", .owner, "Which one was the bread with caraway?")
      await talk.say("9:13", .bot, "The one from 1974, on the card with the coffee stain.")
    }

    /// A talk of years, to see how it scrolls. Each message says its number.
    private func long() async {
      await prepare(Array(Self.bots.prefix(1)), pinned: [])
      let talk = await talk("poppy", "Years", "0:01")
      let more =
        " It is a little longer than the others, so that the rows are not all of one height."
      for number in 1...10_000 {
        let words = "Message \(number)." + (number.isMultiple(of: 3) ? more : "")
        await talk.say("0:01", number.isMultiple(of: 4) ? .owner : .bot, words)
      }
    }

    /// Messages of one line and of half a screen, so that the height of one says little about the others.
    private func uneven() async {
      await prepare(Array(Self.bots.prefix(1)), pinned: [])
      let talk = await talk("poppy", "Months", "0:01")
      let more = " One more thing was found on the way, and it is written down here."
      for number in 1...600 {
        let isLong = number.isMultiple(of: 5)
        let words = "Message \(number)." + String(repeating: more, count: isLong ? number % 13 : 0)
        await talk.say("0:01", number.isMultiple(of: 4) ? .owner : .bot, words)
      }
    }

    // MARK: The talks

    private func poppy(_ scene: String, _ samples: Samples) async {
      switch scene {
      case "talk":
        let talk = await talk("poppy", "This morning", "8:00")
        await talk.say(
          "8:00", .bot,
          "Morning. Three things need you today:\n\n1. **Confirm the dentist.** Thursday at 15:30, they sent a reminder.\n2. **Renew the car insurance.** The new price is 38 EUR lower.\n3. **Kim’s birthday** is on Saturday. I have three ideas."
        )
        await talk.say("8:01", .owner, "Do 1 and 2. Show me the ideas.")
        await talk.say(
          "8:02", .bot,
          "Both done. The dentist has you down, and the insurance renews at 412 EUR.")
      case "choice":
        let talk = await dinner()
        await talk.show("9:37", samples, Self.tables())
      case "letter":
        let talk = await talk("poppy", "The insurance letter", "11:20")
        await talk.say("11:20", .owner, "What does the insurance letter say?")
        await talk.say(
          "11:21", .bot,
          "It renews on 1 February at 412 EUR a year, 38 less than now. Nothing to do unless you want to switch."
        )
        let paper = DemoPaper.renewal
        await daemon.keep(paper)
        await talk.show(
          "11:21", samples,
          .file(FileCard(blob: sha256Hex(paper), name: "Renewal 2027.pdf", preview: "3 pages")))
      case "pictures": await pictures(samples)
      case "steps":
        let talk = await talk("poppy", "Sorting the tax papers", "14:10")
        await talk.say("14:10", .owner, "Start on the tax papers.")
        await talk.say(
          "14:10", .bot, "On it. I’ll show you the form before anything is sent.")
        let run = await talk.work("14:10", "Reading the two that don’t match")
        await talk.show("14:10", samples, Self.papers, of: run)
      case "work", "work_waits": await years(scene, samples)
      case "connections", "connections_lost":
        let talk = await talk("poppy", "Your day", "8:00")
        await talk.say("8:00", .owner, "What’s on today?")
        await talk.say(
          "8:01", .bot, "Lunch with Kim at 12:30. I can’t see your work calendar right now.")
        await talk.show(
          "8:01", samples,
          .signIn(SignInCard(accountId: "acc_firm", reason: "expired", name: "Microsoft 365")))
      case "sites":
        let talk = await talk("poppy", "The olive oil", "8:00")
        await talk.say("8:00", .owner, "Order the usual olive oil, please.")
        await talk.say("8:01", .bot, "The shop wants you to sign in first.")
        await atSite(talk, samples)
      case "connections_offer":
        let talk = await talk("poppy", "Work mail", "8:00")
        await talk.say("8:00", .owner, "Connect my Google mail for work, please.")
        await talk.say(
          "8:01", .bot, "Tap the card. I can read it once you have signed in.")
        await talk.show(
          "8:01", samples,
          .notice(
            NoticeCard(
              code: "connect_offer", text: "Google can be connected to Work.", actions: [.open],
              opens: NoticePlace(
                place: .connectionSheet,
                values: ["service": .string("google"), "space": .string("work")]))))
      case "heard":
        let talk = await dinner()
        await talk.answered("9:37", samples, Self.tables("Friday at 19:00"))
        await talk.say("9:38", .owner, "A. Friday at 19:00.")
        await talk.wait()
      case "done":
        let talk = await dinner()
        await talk.answered("9:37", samples, Self.tables("Friday at 19:00"))
        await talk.say("9:38", .owner, "A. Friday at 19:00.")
        await talk.say(
          "9:40", .bot, "Booked. Friday at 19:00, four people. Kim has the invitation.")
      case "saved": await saved(samples)
      default:
        let talk = await dinner()
        await talk.answered("9:37", samples, Self.tables("Friday at 19:00"))
        await talk.say("9:38", .owner, "A. Friday at 19:00.")
        await talk.work("9:39", "Choosing 19:00 for four")
      }
    }

    /// The page of a shop that waits for the owner, and one that opens from Connections.
    private func atSite(_ talk: Talk, _ samples: Samples) async {
      var site = FakeSite(DemoConnections.shop, page: "https://shop.example/account/login")
      let page = FakeDaemon.page(of: site, label: "Olive shop", until: now.millis + 900_000)
      await talk.show(
        "8:01", samples,
        .signIn(
          SignInCard(
            accountId: site.account, reason: "expired", name: page.label, of: .site, site: page)))
      await daemon.turn { [site] daemon in
        if let card = daemon.cards.last { daemon.sites.pages[card.id] = site }
      }
      site.page = "https://club.example/login"
      await daemon.turn { [site] in $0.sites.opens = site }
    }

    /// Work that has gone on for some hours, and work that waits for more money.
    private func years(_ scene: String, _ samples: Samples) async {
      let talk = await talk("poppy", "Sorting the photos", "6:10")
      await talk.say("6:10", .owner, "Sort all my photos of the last ten years by place.")
      await talk.say("6:11", .bot, "On it. I’ll use at most 5 dollars and 8 hours.")
      let waits = scene == "work_waits"
      let run = await talk.goOn(
        "6:11", "Sort all my photos of the last ten years by place",
        [
          "Sorted 2017 to 2019, 4,100 photos. 2020 comes next.",
          "Sorted 2020 and 2021. 38 photos have no place, so they are in a folder of their own.",
          "Sorted 2022 and 2023, 5,300 photos. 2024 comes next.",
        ], waits: waits)
      guard waits else { return }
      await talk.show(
        "9:20", samples,
        .notice(
          NoticeCard(
            code: "long_work_waits",
            text:
              "“Sort all my photos” waits. It has spent $4.62 of $5.00, and that leaves too little for one more stretch.",
            actions: [.raise, .stopHere],
            raise: NoticeRaise(limit: .run, runId: run, ceilingMicro: 8_000_000))), of: run)
    }

    /// What a bot sends and what it is sent: one picture, four of them, and what is only named.
    private func pictures(_ samples: Samples) async {
      let talk = await talk("poppy", "The walk on Sunday", "18:02")
      let mine = (11...13).map { DemoPictures.photo($0) }
      for photo in mine { await daemon.keep(photo) }
      await talk.say(
        "18:02", .owner, "Which of these three is the one for the cover?",
        files: mine.enumerated().map { ($1, "IMG_\(2001 + $0).jpg", "image/jpeg") })
      await talk.say("18:03", .bot, "The first one. I made it a little warmer:")
      let cover = DemoPictures.photo(15, width: 1600, height: 1000, type: .png)
      await daemon.keep(cover)
      await talk.show(
        "18:03", samples, .file(FileCard(blob: sha256Hex(cover), name: "Cover.png")))
      await talk.say("18:04", .owner, "Good. Four more like it, and the chart as you drew it.")
      let sizes = [(1200, 900), (900, 1200), (1600, 900), (1000, 1000)]
      for (number, size) in sizes.enumerated() {
        let more = DemoPictures.photo(16 + number, width: size.0, height: size.1)
        await daemon.keep(more)
        await talk.show(
          "18:0\(5 + number)", samples,
          .file(FileCard(blob: sha256Hex(more), name: "Cover \(number + 2).jpg")))
      }
      // A drawing can hold a program, so it is never drawn here.
      let chart = Data(
        #"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#.utf8)
      await daemon.keep(chart)
      await talk.show(
        "18:09", samples, .file(FileCard(blob: sha256Hex(chart), name: "Chart.svg")))
    }

    /// What the owner wrote down for the vault, in a message and in a file.
    private func saved(_ samples: Samples) async {
      let visa = VaultChip(
        item: "itm_demo_1", kind: .card, title: "Visa", hint: VaultHint(ending: "1111"))
      let wifi = VaultChip(item: "itm_demo_2", kind: .wifi, title: "Home Wi-Fi", hint: VaultHint())
      let gym = VaultChip(item: "itm_demo_3", kind: .membership, title: "Gym", hint: VaultHint())
      let talk = await talk("poppy", "The theatre", "9:20")
      let card = "4111 1111 1111 1111"
      await daemon.say(
        "Two tickets for Saturday, please. Use \(card), and sit us near the front.",
        hiding: card, as: visa, in: talk.id, at: Self.moment("9:20", now))
      // Undo works for ten minutes, whatever the clock of the scene says.
      await daemon.keep(card, as: visa)
      await talk.say(
        "9:21", .bot, "Row 4, seats 11 and 12. I’ll pay with the Visa when you say so.")
      await daemon.keep("not-a-real-password", as: wifi)
      await daemon.keep("not-a-real-number", as: gym)
      await talk.show(
        "9:24", samples,
        .notice(
          NoticeCard(
            code: "vault_moved", text: "I moved 2 things from Poppy’s notes to the vault.",
            actions: [.ack], chips: [wifi, gym])))
    }

    private func dinner() async -> Talk {
      let talk = await talk("poppy", "Booking the table", "9:36")
      await talk.say("9:36", .owner, "Dinner for four on Friday. Somewhere Kim likes.")
      return talk
    }

    private static func tables(_ answer: String? = nil) -> CardRecord.Body {
      .question(
        QuestionCard(
          prompt: "Trattoria Example has three tables for four. Pick one and I’ll book it.",
          options: ["Friday at 19:00", "Friday at 20:30", "Saturday at 19:30"],
          allowFreeText: false, answer: answer))
    }

    private static let papers = CardRecord.Body.progress(
      ProgressCard(
        title: "Tax papers 2026",
        steps: [
          ProgressStep(label: "Collected 14 receipts from mail", state: .done),
          ProgressStep(label: "Matched them to the bank statement", state: .done),
          ProgressStep(label: "Reading the two that don’t match", state: .doing),
          ProgressStep(label: "Fill in the form", state: .todo),
          ProgressStep(label: "Show you before anything is sent", state: .todo),
        ]))

    private func ledger(_ scene: String, _ samples: Samples) async {
      guard scene != "table" else {
        let talk = await talk("ledger", "The house", "12:02")
        await talk.say("12:02", .owner, "What did the house cost this quarter?")
        await talk.say("12:03", .bot, "478.47 EUR. Power went up as it got colder.")
        await talk.show("12:03", samples, Self.house)
        await talk.say("12:04", .owner, "Is that normal?")
        await talk.say(
          "12:05", .bot, "Yes. Last winter it was 301 EUR for power in the same months.")
        return
      }
      let talk = await talk("ledger", "November", "9:12")
      await talk.say("9:12", .owner, "What did the bank charge us in November?")
      await talk.say("9:12", .bot, "To see that I need to sign in to Northbank.")
      let site = "https://northbank.example"
      let use = samples.action(
        tool: "sign_in", operation: "use", target: ["origin": .string(site)],
        payload: "customer 7700", bot: "ledger")
      await talk.show(
        "9:12", samples,
        samples.approval(
          "act_01JZ0000000000000000000011", use, payload: "customer 7700",
          rule: "Your mode asks before anything has an effect outside. (mode.ask)", floor: false,
          choices: [.once, .always, .deny],
          grant: samples.grant(use, .site(SiteSubject(origin: site))), expiresIn: 22))
    }

    /// A mail that is ready to go, with a picture.
    private func landlord(_ talk: Talk, _ samples: Samples) async {
      let words =
        "Dear Ms Varga,\n\nThursday between 9 and 11 works. The plumber can use the side door; I’ll leave it unlocked.\n\nKind regards"
      let target = MailTarget(
        account: "me@home.example", to: ["h.varga@lakeside-homes.example"], cc: [], bcc: [],
        subject: "Re: Radiator in the hall",
        attachments: [SignedAttachment(name: "Radiator.jpg", sha256: sha256Hex(Samples.fileData))])
      await talk.show(
        "9:38", samples,
        samples.approval(
          "act_01JZ0000000000000000000014",
          samples.action(target: Samples.object(target), payload: words, bot: "post"),
          payload: words,
          rule: "Nothing was ever sent to this address before. (floor.first_contact)", floor: true,
          choices: [.once, .deny], expiresIn: 58))
    }

    private static let house = CardRecord.Body.table(
      TableCard(
        title: "", columns: ["", "Power", "Water", "Net"],
        rows: [
          ["October", "84.10", "31.40", "29.99"], ["November", "96.70", "30.20", "29.99"],
          ["December", "112.30", "33.80", "29.99"], ["Quarter", "293.10", "95.40", "89.97"],
        ]))

    private func mara(_ samples: Samples) async {
      let talk = await talk("mara", "Groceries", "9:38")
      await talk.say("9:38", .owner, "Order the usual.")
      await talk.say(
        "9:38", .bot, "The basket is ready: 18.40 EUR, delivery tomorrow before noon.")
      let site = "https://shop.example"
      let payload = "Oat milk × 2, coffee filters, dish soap refill, delivery"
      let pay = samples.action(
        tool: "buy", operation: "checkout",
        target: [
          "origin": .string(site), "total": .string("18.40 EUR"),
          "card": .string("Visa ending 1111"),
        ], payload: payload, bot: "mara")
      await talk.show(
        "9:38", samples,
        samples.approval(
          "act_01JZ0000000000000000000012", pay, payload: payload,
          rule: "Your mode asks before anything has an effect outside. (mode.ask)", floor: false,
          choices: [.once, .always, .deny],
          grant: samples.grant(pay, .site(SiteSubject(origin: site))), covers: [.tainted],
          expiresIn: 4.2))
    }

    private func post(_ scene: String, _ samples: Samples) async {
      let talk = await talk("post", "Morning mail", "8:00")
      await talk.say(
        "8:00", .bot,
        "Morning mail is done. 41 new, 4 drafts ready, and one needs you: your landlord wants to send a plumber."
      )
      if scene == "mail" { return await landlord(talk, samples) }
      guard scene == "draft" else { return }
      await talk.say(
        "8:01", .owner, "Thursday morning works. Tell her about the side door.")
      await talk.show(
        "8:02", samples,
        .draft(
          DraftCard(
            draftId: "dft_01JZ0000000000000000000009", rev: 1, state: .open,
            target: .mail(
              MailTarget(
                account: "me@home.example", to: ["h.varga@lakeside-homes.example"], cc: [], bcc: [],
                subject: "Re: Radiator in the hall", attachments: [])),
            recipients: [
              RecipientName(handle: "h.varga@lakeside-homes.example", name: "Hana Varga")
            ],
            text:
              "Dear Ms Varga,\n\nThursday between 9 and 11 works. The plumber can use the side door; I’ll leave it unlocked.\n\nKind regards",
            withSignature: false, voice: "personal", voiceVersion: 2, voiceReason: "",
            language: "en", flags: [], claims: [], lint: .object(["failures": .array([])]),
            grantMaySend: false, canSend: nil, earlier: [])))
    }

    // MARK: Helpers

    private func prepare(_ bots: [BotRecord], pinned: [Slug]) async {
      await daemon.turn { [now] in
        $0.bots = bots
        $0.home = DemoHome.files(bots, now: now)
      }
      await daemon.store(
        "roster",
        .object([
          "sections": .array([]), "pinned": .array(pinned.map(JSONValue.string)),
          "hidden": .array([]),
        ]), "dev_2")
    }

    private func said(
      _ bot: Slug, daysAgo: Int, _ time: String, _ words: String, unread: Bool = false
    ) async {
      let talk = await talk(bot, "", time, daysAgo: daysAgo, isRead: !unread)
      await talk.say(time, .bot, words)
    }

    private func talk(
      _ bot: Slug, _ title: String, _ time: String, daysAgo: Int = 0, isRead: Bool = true
    ) async -> Talk {
      let day = Calendar.current.date(byAdding: .day, value: -daysAgo, to: now) ?? now
      let start = Self.moment(time, day)
      let id = await daemon.id("thr", at: start)
      await daemon.add(
        thread: ThreadRecord(
          id: id, bot: bot, space: "personal", title: title, sessionNo: 1,
          labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
          createdAt: start.millis))
      if isRead { await daemon.store("read:\(id)", .object(["seq": .integer(9999)]), "dev_2") }
      return Talk(id: id, daemon: daemon, day: day)
    }

    fileprivate static func moment(_ time: String, _ day: Date) -> Date {
      let parts = time.split(separator: ":").compactMap { Int($0) }
      return Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: day)
        ?? day
    }

    /// One talk that is being filled, at times of its day.
    private struct Talk {
      let id: ThreadId
      let daemon: FakeDaemon
      let day: Date

      func say(
        _ time: String, _ role: MessageRecord.Role, _ text: String,
        files: [(data: Data, name: String, type: String)] = []
      ) async {
        let pictures = files.map {
          MessageBlock.attachment(
            AttachmentBlock(
              blob: sha256Hex($0.data), name: $0.name, mediaType: $0.type, size: $0.data.count,
              inputKind: "attached"))
        }
        let date = DemoScenes.moment(time, day)
        await daemon.add(
          message: MessageRecord(
            id: daemon.id("msg", at: date), threadId: id, role: role,
            source: role == .owner ? .owner : .bot,
            blocks: pictures + [
              .text(TextBlock(text: text, inputKind: role == .owner ? .typed : nil))
            ], origin: role == .owner ? .owner : .agent, createdAt: date.millis))
      }

      func show(
        _ time: String, _ samples: Samples, _ body: CardRecord.Body, state: CardState = .open,
        of run: RunId? = nil
      ) async {
        var samples = samples
        samples.thread = id
        let id = await daemon.id("crd", at: DemoScenes.moment(time, day) + 1)
        var card = samples.card(body, id: id, state: state)
        card.runId = run
        await daemon.add(card: card)
      }

      func answered(_ time: String, _ samples: Samples, _ body: CardRecord.Body) async {
        await show(time, samples, body, state: .resolved)
      }

      @discardableResult
      func work(_ time: String, _ step: String) async -> RunId {
        let run = await daemon.id("run", at: DemoScenes.moment(time, day))
        whenSeen {
          await $0.run(run, .running, in: id)
          await $0.append(
            .stepProgress(StepProgress(runId: run, tool: "browser", summary: step)), in: id)
        }
        return run
      }

      /// Long work that is in the part after the last of these lines.
      func goOn(_ time: String, _ task: String, _ lines: [String], waits: Bool) async -> RunId {
        let start = DemoScenes.moment(time, day)
        let run = await daemon.id("run", at: start)
        for (index, line) in lines.enumerated() {
          await daemon.append(
            .runLeg(
              RunLeg(
                runId: run, leg: index + 1, line: line, task: task,
                spentMicro: 1_540_000 * (index + 1), limitMicro: 5_000_000,
                startedAt: start.millis, deadlineAt: (start + 8 * 3600).millis)), in: id)
        }
        whenSeen {
          if waits {
            return await $0.run(run, .needsOwner, needs: .limit, reason: "budget", in: id)
          }
          await $0.run(run, .running, in: id)
          await $0.append(
            .stepProgress(StepProgress(runId: run, tool: "files", summary: "Sorting March 2024")),
            in: id)
        }
        return run
      }

      func wait() async {
        let run = await daemon.id("run")
        whenSeen { await $0.run(run, .queued, in: id) }
      }

      /// What runs is told only to a device that is connected.
      private func whenSeen(_ act: @escaping @Sendable (FakeDaemon) async -> Void) {
        Task { [daemon] in
          while await !daemon.isWatched { try? await Task.sleep(for: .milliseconds(20)) }
          await act(daemon)
        }
      }
    }
  }
#endif
