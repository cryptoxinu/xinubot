#if os(iOS)
  import Look
  import SwiftUI
  import Testing
  import XinuCardsTesting
  import XinuDemo
  import XinuProtocol
  import XinuSync
  import XinuVerify

  @testable import XinuCards
  @testable import XinuFeatures

  /// A hyphen that the system adds at the end of a line reads as a letter of the address. At the largest letters every
  /// long word is broken, so each text that names an address, an amount or a person has to say that it is `exactly()`
  /// this.
  @MainActor @Suite struct ExactlyTests {
    private nonisolated static let host = "internationalrestaurantreservations.example"
    private nonisolated static let account = "conversationpartner@\(host)"
    private let samples = Samples()
    private let bot = BotFace(
      slug: "poppy", name: "Internationalisation Representative", shape: .egg, colour: .tomato)

    private func expectNone(_ view: some View, _ what: String) {
      let found = AddedHyphens.look(at: view.padding(.horizontal, 20))
      #expect(found.texts > 0, "\(what): nothing was drawn")
      #expect(found.hyphens == 0, "\(what)")
    }

    /// Without this the test could look at nothing.
    @Test func anAddedHyphenIsFound() {
      let address = Self.account
      #expect(AddedHyphens.look(at: Text(verbatim: address)).hyphens == 1)
      #expect(AddedHyphens.look(at: Text(verbatim: address).exactly()).hyphens == 0)
      // A localized text brings its own language, whatever is said to it.
      #expect(AddedHyphens.look(at: Text("Sign in to \(address)").exactly()).hyphens == 1)
      #expect(AddedHyphens.look(at: Text(exactly: "Sign in to \(address)")).hyphens == 0)
    }

    private var signIn: CardRecord.Body {
      let content = samples.action(
        tool: "sign_in", operation: "use",
        target: ["origin": .string("https://\(Self.host)"), "account": .string(Self.account)],
        payload: Self.account)
      return samples.approval(
        "act_01JZ0000000000000000000003", content, payload: Self.account,
        rule: "Ask before Internationalisation Representative signs in", floor: false,
        choices: [.once, .task, .always, .never, .deny],
        grant: samples.grant(content, .site(SiteSubject(origin: "https://\(Self.host)"))),
        covers: [.tainted], taint: Self.host, disclosure: Self.account,
        earlier: [EarlierCopy(id: "act_0", state: "unknown", at: samples.at(minutes: -9))],
        expiresIn: 42)
    }

    private var addOn: CardRecord.Body {
      let content = samples.action(
        tool: "mcp:internationalreservations:confirmreservationsautomatically", operation: "call",
        target: ["representative": .string(Self.account)], payload: Self.account)
      return samples.approval(
        "act_01JZ0000000000000000000004", content, payload: Self.account, rule: "Ask", floor: true,
        choices: [.once, .deny], expiresIn: 42)
    }

    private func expectNone(_ request: SigningRequest, _ card: CardRecord?, _ what: String)
      async throws
    {
      let (_, workspace) = try await open(.empty)
      let model = SigningModel(SigningItem(request: request, card: card), workspace: workspace) {}
      await model.load()
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      for choice in model.approval == nil ? [.once] : model.standingChoices {
        model.choice = choice
        expectNone(
          VStack(alignment: .leading) {
            SigningPage(model: model, stage: stage, workspace: workspace, bots: [bot])
          }, "\(what), \(choice.rawValue)")
        model.end(of: model.reading, isVisible: true)
        expectNone(
          SigningFoot(model: model, isLive: true, turn: { _ in }, toEnd: {}),
          "the foot of \(what), \(choice.rawValue)")
      }
    }

    @Test func theSigningSheetAddsNone() async throws {
      for (body, what) in [(signIn, "a sign-in"), (addOn, "an add-on")] {
        let card = samples.card(body)
        try await expectNone(.decision(try verify(card), .once), card, what)
      }
      let renewal = samples.card(samples.renewal())
      try await expectNone(.renewal(renewal), renewal, "a renewal")
      let term = samples.grant(
        samples.action(), .wroteFirst(WroteFirstClass(account: Self.account)))
      let alone = samples.card(
        samples.mandate([
          samples.sheet([term], switches: [.tainted], source: Self.account),
          samples.sheet([term, term], staying: 1, number: 3, why: .renewal),
        ]))
      try await expectNone(.mandate(try verify(mandates: alone)), alone, "what is done alone")
      let items = [
        AutomationRef(
          bot: "internationalisation-representative", slug: "confirmreservationsautomatically",
          version: 4, digest: String(repeating: "ab", count: 32))
      ]
      try await expectNone(
        .owner(
          .automation(
            OwnerAutomation(
              expiresAt: 0, epoch: 1, deviceId: "", nonce: "", purpose: .enable, items: items))),
        nil, "an automation")
      expectNone(SheetWarning("“\(Self.account)” is not what you saw in the draft."), "a warning")
    }

    /// An account and a service are named on every page of a connection, and a service has the name that it gives itself.
    @Test func connectionsAddNone() async throws {
      let service = "Internationalrestaurantreservations"
      let scene = try await ConnectionsScene([
        DemoConnections.connected("acc_1", Self.account),
        DemoConnections.connected("acc_2", Self.account, service: "lists") {
          ($0.words, $0.reason, $0.next) = (.needsYou, "expired", .signIn)
        },
      ])
      scene.demo.connections.turn { state in
        for at in state.services.indices { state.services[at].name = service }
      }
      await scene.model.load()
      expectNone(ConnectionsList(model: scene.model) { _, _, _ in }, "the list")
      let taken = SignInAnswer(
        status: .pendingIdentity, why: .space, shown: Self.account, takenIn: "work")
      let pages: [(ConnectionFlow.Page, AccountId?, String)] = [
        (.service("google"), nil, "a suite"), (.service("lists"), nil, "a service"),
        (.detail, "acc_1", "a connection"), (.detail, "acc_2", "a lost one"),
        (.key, "acc_2", "a key"), (.choice(taken), "acc_1", "a choice"),
        (.connected(account: Self.account, item: "Lunch"), "acc_1", "a new one"),
        (.confirmRemoval(part: nil), "acc_1", "a removal"),
        (.said(ConnectionWords.partRemoved(service, "Calendar")), "acc_1", "what was done"),
      ]
      for (page, id, what) in pages {
        expectNone(ConnectionSheet(flow: scene.flow(page, id: id)), what)
      }
    }

    /// A model, a company and an account have the names that others gave them.
    @Test func modelsAndSignInsAddNone() async throws {
      let name = "Internationalrestaurantreservations"
      let scene = try await PickerScene("models_out")
      scene.demo.models.turn { state in
        (state.now, state.automatic.words) = ("\(name), today", "Small things go to \(name).")
        for group in state.groups.indices {
          for at in state.groups[group].models.indices {
            state.groups[group].models[at].name = name
          }
        }
        for at in state.automatic.families.indices { state.automatic.families[at].name = name }
        for at in state.signIns.indices {
          (state.signIns[at].label, state.signIns[at].email) = (name, Self.account)
          state.signIns[at].text = Self.account
        }
      }
      let picker = await scene.picker(.thread("thr_1"), .everyone)
      expectNone(PickerPages(model: picker), "the models")
      picker.show(.bounds)
      expectNone(PickerPages(model: picker), "the bounds")
      let everyone = await scene.picker(.everyone)
      await everyone.choose(try #require(everyone.answer?.groups.first?.models.last))
      expectNone(PickerPages(model: everyone), "the look at everyone")
      let answered = AnsweredBy(provider: "x", model: "x", name: name, line: "\(name), hard work")
      expectNone(
        AnsweredLine(
          answered: answered, opens: SignInsSurface.list, stage: scene.stage,
          thread: ThreadModel("thr_1", workspace: scene.workspace)),
        "the line under an answer")
      let flow = await scene.signIn("acc_openai")
      expectNone(SignInsList(model: flow.model) { _ in }, "the sign-ins")
      for page in [SignInFlow.Page.start, .allow, .removal] {
        flow.show(page)
        expectNone(SignInParts(flow: flow).words, "a sign-in, \(page)")
      }
    }

    @Test func whatNeedsTheOwnerAddsNone() {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      let question = CardRecord.Body.question(
        QuestionCard(
          prompt: "Shall I write to \(Self.account)?", options: [Self.account, Self.host],
          allowFreeText: true))
      let account = CardRecord.Body.signIn(SignInCard(accountId: Self.account, reason: "expired"))
      let reminder = Samples.reminder("Write to \(Self.account)", source: Self.host)
      let alone = samples.mandate([
        samples.sheet([samples.mailTerm], purpose: "Write to \(Self.account)")
      ])
      for body in [signIn, addOn, question, account, reminder, alone] {
        let card = samples.card(body)
        let status = CardStatus(state: .open, now: samples.now)
        expectNone(NeedText(card: card), "the question of \(card.kind)")
        expectNone(
          CardActs(card, status: status, stage: stage) { _ in }, "the acts of \(card.kind)")
        expectNone(PassedNeed(card: card, bot: bot) {}, "\(card.kind), put off")
        expectNone(EarlierNeed(card: card, bot: bot, now: samples.now) {}, "\(card.kind), earlier")
        expectNone(CardFrame(card: card, status: status, bot: bot, stage: stage), card.kind)
      }
    }

    /// By the name of a site the owner decides whom to trust, so it never ends in dots. Neither does what a card says of
    /// the things that came in, whose last line can be what was not read.
    @Test(arguments: [DynamicTypeSize.large, .accessibility5]) func noNameOfASiteIsCut(
      size: DynamicTypeSize
    ) {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      let bot = BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)
      let status = CardStatus(state: .open, now: samples.now)
      let site = "bookings.\(Self.host)"
      let check = CardRecord.Body.challenge(
        ChallengeCard(
          leaseId: "lse_1", site: site, reason: "It asks for a person",
          pinnedUntil: samples.at(minutes: 9)))
      func expectWhole(_ view: some View, _ what: String) {
        let found = AddedHyphens.look(at: view.padding(.horizontal, 20), size: size)
        #expect(found.texts > 0, "\(what): nothing was drawn")
        #expect(found.cut == 0, "\(what)")
      }
      for body in [signIn, check] {
        let card = samples.card(body)
        expectWhole(NeedText(card: card), "the question of \(card.kind)")
        expectWhole(PassedNeed(card: card, bot: bot) {}, "\(card.kind), put off")
        expectWhole(EarlierNeed(card: card, bot: bot, now: samples.now) {}, "\(card.kind), earlier")
        expectWhole(CardFrame(card: card, status: status, bot: bot, stage: stage), card.kind)
      }
      let form = samples.card(samples.errand(.proposed) { $0.site = "https://\(site)" })
      expectWhole(NeedText(card: form), "where the form goes")
      let digest = samples.card(samples.digest())
      expectWhole(CardFrame(card: digest, status: status, bot: bot, stage: stage), digest.kind)
      let long = Text(verbatim: site + site + site).lineLimit(1)
      #expect(AddedHyphens.look(at: long, size: size).cut == 1, "a text that is cut is not found")
    }
  }
#endif
