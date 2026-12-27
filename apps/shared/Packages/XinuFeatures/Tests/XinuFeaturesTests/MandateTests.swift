import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// What a bot may do alone, on the phone: read whole, signed once, stopped with two taps (L42c).
@MainActor @Suite struct MandateTests {
  private let samples = Samples()

  private func sheet(_ body: CardRecord.Body) async throws -> (demo: Demo, model: SigningModel) {
    let (demo, workspace) = try await open(.empty)
    let card = samples.card(body)
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = SigningModel(
      SigningItem(request: .mandate(try verify(mandates: card)), card: card), workspace: workspace
    ) {}
    await model.load()
    return (demo, model)
  }

  private func two() -> CardRecord.Body {
    samples.mandate([
      samples.sheet([samples.mailTerm], switches: [.tainted]),
      samples.sheet([samples.mailTerm, samples.mailTerm], staying: 1, number: 3, why: .renewal),
    ])
  }

  @Test func oneFaceSignsEverySheetOfTheCard() async throws {
    let (demo, model) = try await sheet(two())
    #expect(!model.canSign)
    guard case .mandate(let sheets, _) = model.content else { return #expect(Bool(false)) }
    let term = sheets[0].fresh[0]
    #expect(!model.covers(term, .tainted))
    model.set(term, .disclosure, true)
    #expect(!model.covers(term, .disclosure), "it was not offered")
    model.set(term, .tainted, true)
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(demo.vault.state.withLock { $0.prompts } == ["Allow this without asking"])
    let request = try #require(
      try await demo.daemon.seen.last { $0.path == "/mandates/confirm" }.map {
        try JSONDecoder().decode(MandateConfirmRequest.self, from: $0.body)
      })
    #expect(request.selections.map(\.terms.count) == [1, 1])
    guard
      case .grant(let body) = try parseSignedBody(
        request.selections[0].terms[0].body, expected: [.grant])
    else { return #expect(Bool(false)) }
    #expect(body.coversTainted && !body.coversDisclosure)
    #expect(await demo.daemon.mandates.map(\.terms.count) == [1, 2])
    #expect(await demo.daemon.cards.last?.state == .resolved)
  }

  @Test func aChangedSheetIsReadAgainAndAForgedOneIsRefused() async throws {
    let (demo, model) = try await sheet(two())
    let task = Task { await model.run() }
    defer { task.cancel() }
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    let id = try #require(model.item.card?.id)
    let other = samples.mandate([samples.sheet([samples.mailTerm], number: 4)])
    await demo.daemon.update(id) { $0.body = other }
    try await eventually("the new one is shown") {
      if case .mandate(let sheets, _) = model.content { sheets.count == 1 } else { false }
    }
    #expect(!model.canSign)
    let forged = samples.mandates[5]
    await demo.daemon.update(id) { $0.body = forged }
    try await eventually("refused") { if case .refused = model.content { true } else { false } }
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  @Test func aGroupSaysHowManyAreInItAndWhatBecomesOfItLater() {
    let later = "Whoever you add to it later is reached too, and you hear of each of them."
    #expect(GrantWords.inGroup(GroupCount(people: 4)) == "4 people. \(later)")
    #expect(GrantWords.inGroup(GroupCount(people: 1)) == "1 person. \(later)")
    #expect(GrantWords.inGroup(GroupCount(people: 0)) == "Nobody. \(later)")
    #expect(
      GrantWords.inGroup(GroupCount(people: 3, unreached: 1))
        == "3 people. 1 of them is not reached, for want of an address that is theirs alone. \(later)"
    )
    #expect(GrantWords.inGroup(nil) == "Your address book does not answer right now. \(later)")
  }

  @Test func aCardThatDoesNotHoldWhatItSaysCannotBeSigned() {
    let catalog = Catalog(registrations)
    func ids(_ body: CardRecord.Body) -> [String] {
      catalog.actions(samples.card(body), CardStatus()).map(\.id)
    }
    #expect(ids(samples.mandates[0]) == ["review", "dismiss"])
    #expect(ids(samples.mandates[5]) == ["dismiss"])
    #expect(ids(samples.mandates[6]) == ["dismiss"])
  }

  /// Everything on a term and a sheet that the owner can judge is said (rule 20).
  @Test func theSheetSaysAllThatItAllows() throws {
    let term = samples.mailTerm
    let fields = GrantWords.fields(term, bot: "Poppy", now: samples.now, saysCovers: true)
    let said = Dictionary(uniqueKeysWithValues: fields.map { ($0.name, $0.value) })
    #expect(said["What"] == "Send a message")
    #expect(said["Where"] == "To whoever wrote to you first, from me@example.com")
    #expect(said["How often"] == "At most 10 a day")
    #expect(said["Same text"] == "The same text to at most 5 people a day")
    for condition in [Condition.firstContact, .invitation] {
      #expect(said["Also"]?.contains(GrantWords.sentence(condition)) == true)
    }
    let subjects: [(Subject, String)] = [
      (.people(PeopleClass(account: "a", handles: ["m", "t"])), "to any of m, t, from a"),
      (
        .recipients(RecipientsSubject(account: "a", handles: ["m", "t"])), "to exactly m, t, from a"
      ),
      (.domain(DomainClass(account: "a", domain: "d.example")), "to anyone at d.example, from a"),
      (.job(JobSubject(bot: "poppy", name: "n")), "for the job “n” of poppy"),
    ]
    for (subject, words) in subjects { #expect(GrantWords.subject(subject) == words) }
    for condition in Condition.allCases {
      #expect(GrantWords.sentence(condition).first?.isUppercase == true)
    }
    let use = Use(
      name: "orders", origin: "https://shop.example",
      operation: UseOperation(pathPrefix: "/orders"),
      credential: UseCredential(secret: "shop-key", place: "header"))
    let reach = MandateWords.reach(
      MandateReach(
        uses: [use], packages: "p", reads: ["a"], writes: ["b"], tools: ["c"], forms: ["d"],
        diskMb: 5))
    #expect(
      reach.map(\.name) == ["Services", "Packages", "Reads", "Changes", "Tools", "Forms", "Disk"])
    #expect(reach[0].value.contains("https://shop.example/orders"))
    #expect(reach[0].value.contains("shop-key"))
  }

  @Test func whatGoesAndWhatChangesIsNamed() {
    let gone = Samples.object(samples.mailTerm)
    let offer = samples.sheet(
      [samples.mailTerm, samples.mailTerm], staying: 1,
      changes: [
        MandateChange(field: "term", from: .object(gone), to: .null),
        MandateChange(field: "term", from: .null, to: .object(gone)),
        MandateChange(field: "awayDays", from: .integer(3), to: .integer(9)),
      ])
    let words = MandateWords.changes(offer, now: samples.now).map(\.words)
    #expect(
      words == [
        "No longer: Send a message to whoever wrote to you first, from me@example.com",
        "Days without you: 3, from now on 9",
      ])
  }

  @Test func theListStopsAndTakesOff() async throws {
    let (demo, workspace) = try await open(.empty)
    let (_, model) = (demo, MandatesModel(host: workspace))
    let card = samples.card(two())
    await demo.daemon.add(card: card)
    await model.load()
    #expect(model.isLoaded && model.waiting.count == 2 && model.working.isEmpty)
    let signing = SigningModel(
      SigningItem(request: .mandate(model.waiting), card: nil), workspace: workspace
    ) {}
    await signing.load()
    signing.end(of: signing.reading, isVisible: true)
    await signing.sign()
    #expect(signing.problem == nil)
    await model.load()
    #expect(model.waiting.isEmpty && model.working.count == 2)
    let long = try #require(model.working.first { $0.terms.count == 2 })
    await model.remove(long.terms[0], from: long)
    #expect(model.problem == nil)
    #expect(model.working.map(\.terms.count) == [1, 1])
    // What was changed elsewhere is read anew, and the owner hears that nothing was done.
    await model.remove(long.terms[1], from: long)
    #expect(model.problem != nil)
    #expect(model.working.map(\.terms.count) == [1, 1])
    await model.stop(model.working[0])
    #expect(model.problem == nil)
    #expect(model.over.map(\.state) == [.stopped] && model.working.count == 1)
    // Less needs no signature.
    #expect(demo.vault.state.withLock { $0.prompts.count } == 1)
  }

  /// Another number is drawn by the daemon, and is read there again before it can be signed (MA-10, MA-11).
  @Test func anotherNumberIsReadAgainBeforeItIsSigned() async throws {
    let (demo, workspace) = try await open(.empty)
    let offer = samples.sheet([samples.mailTerm], switches: [.tainted])
    await demo.daemon.wait(for: [offer])
    let model = SigningModel(
      SigningItem(request: .mandate([try verify(offer)]), card: nil), workspace: workspace
    ) {}
    await model.load()
    guard case .mandate(let first, _) = model.content else { return #expect(Bool(false)) }
    model.set(first[0].fresh[0], .tainted, true)
    model.end(of: model.reading, isVisible: true)
    await model.setMost(50, on: first[0].fresh[0])
    #expect(model.problem == nil && !model.canSign, "the new one was not read yet")
    guard case .mandate(let sheets, _) = model.content else { return #expect(Bool(false)) }
    #expect(sheets[0].fresh.map(\.grant.perDay) == [50])
    #expect(model.covers(sheets[0].fresh[0], .tainted), "what the owner turned on stays on")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil)
    #expect(await demo.daemon.mandates.first?.terms.map(\.grant.perDay) == [50])
    // What is signed again keeps the numbers that it had.
    let renewal = try verify(samples.sheet([samples.mailTerm], why: .renewal))
    #expect(!renewal.takesNumbers)
  }

  @Test func theCardOfAnActTakesAnotherNumberToo() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = samples.card(samples.approval())
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = SigningModel(
      SigningItem(request: .decision(try verify(card), .always), card: card), workspace: workspace
    ) {}
    let task = Task { await model.run() }
    defer { task.cancel() }
    try await eventually("the sheet is open") { model.choice == .always }
    model.set(.tainted, true)
    await model.setMost(5, on: try #require(model.approval?.term))
    #expect(model.problem == nil)
    try await eventually("the new number is shown") { model.grant?.perDay == 5 }
    #expect(model.choice == .always && model.covering == [.tainted] && !model.canSign)
  }

  @Test func theSheetSaysWhatRestsWhoSignedItAndWhatCounts() throws {
    let now = samples.now
    func offer(_ index: Int) throws -> MandateOffer {
      try verify(mandates: samples.card(samples.mandates[index]))[0].offer
    }
    let (gone, ended) = (try offer(7), try offer(8))
    #expect(MandateWords.signer(gone, now: now)?.hasPrefix("“Old iPhone” signed this") == true)
    let early = now.addingTimeInterval(-60 * 60)
    #expect(
      MandateWords.title(ended, bot: "Poppy", now: early) == "Extend permission for Poppy?")
    for offer in [gone, ended] {
      #expect(MandateWords.title(offer, bot: "Poppy", now: now) == "Renew permission for Poppy?")
      #expect(MandateWords.rests(offer, now: now) == "This permission is paused until you sign.")
    }
    #expect(MandateWords.rests(ended, now: early) == nil)

    // An everyday list has no amount of its own (MA-3), and a limit is named for whom it holds (MA-16).
    var sheet = samples.sheet([samples.mailTerm], everyday: true)
    #expect(MandateWords.balance(sheet.sheet) == "Counts under your limits for all bots")
    sheet.sheet.everyday = false
    #expect(MandateWords.balance(sheet.sheet).hasPrefix("At most $2.00 a day"))
    sheet.bounds = [
      MandateBound(field: "balance.modelDayMicro", value: 1_000_000, limit: "bot_day:poppy"),
      MandateBound(field: "balance.modelMonthMicro", value: 9_000_000, limit: "month"),
    ]
    #expect(
      MandateWords.bounds(sheet) == [
        "Your limit of $1.00 a day for this bot counts first.",
        "Your limit of $9.00 a month for all bots counts first.",
      ])

    // A term without a number says so (MA-11).
    var term = samples.mailTerm
    (term.perDay, term.mandateId) = (nil, "man_1")
    let fields = GrantWords.fields(term, bot: "Poppy", now: now, saysCovers: true)
    #expect(fields.first { $0.id == GrantWords.often }?.value == "Any number a day")
  }

  /// The button names what happens, and the list of what waits says it without the name that stands above it.
  @Test func theButtonAndTheInboxSayWhatItIs() {
    func offers(_ index: Int) -> [MandateOffer] {
      guard case .mandate(let body) = samples.mandates[index] else { return [] }
      return body.offers
    }
    #expect(MandateWords.act(offers(0)) == "Let it do this")
    #expect(MandateWords.act(offers(1)) == "Renew permissions")
    #expect(MandateWords.act(offers(8)) == "Renew permission")
    #expect(MandateWords.act(offers(0) + offers(0)) == "Sign all 2")
    let card = samples.card(samples.mandates[1])
    #expect(NeedWords.question(card) == "Extend permission for it?")
    #expect(NeedWords.line(card) == "Answer mails about bookings, and 1 more")
    #expect(
      NeedWords.question(samples.card(samples.mandates[5])) == "A sheet that cannot be signed")
    let ended = NeedWords.line(samples.card(samples.mandates[8]))
    #expect(ended == "Answer mails about bookings")
    let reminder = samples.card(Samples.reminder("Call the dentist"))
    #expect(NeedWords.question(reminder) == "Call the dentist")
  }

  /// A permission that rests already ends with the second button, so that one says so. "Not now" stays for what can be
  /// asked again.
  @Test func whatRestsIsEndedByAButtonThatSaysSo() throws {
    let status = CardStatus(state: .open, outbox: nil, held: nil, now: samples.now)
    func away(_ index: Int) throws -> CardAction {
      let model = try MandateModule.model(samples.card(samples.mandates[index]))
      let found = MandateModule.actions(model, status).first { $0.putsAway }
      return try #require(found)
    }
    let new = try away(0)
    #expect(String(localized: new.title) == "Not now" && !new.ends && new.isNotNow)
    let rests = try away(8)
    #expect(String(localized: rests.title) == "End permission" && rests.ends && !rests.isNotNow)
    #expect(rests.style != .main)
  }

  @Test func renewalKeepsTheWholeAccountOnItsOwnLine() {
    let action = samples.action(tool: "calendar", operation: "create")
    for account in ["me@example.com", "booking.confirmations+family@long-domain.example.com"] {
      let grant = samples.grant(action, .account(AccountSubject(account: account)))
      #expect(GrantWords.renewalSummary(grant) == "Create an event with this account\n\(account)")
    }
    #expect(GrantWords.renewalSummary(samples.mailTerm).contains("to whoever wrote to you first"))
  }

  @Test func undoCannotTurnNotNowIntoEndIt() throws {
    let card = samples.card(samples.mandates[8])
    let model = try MandateModule.model(card)
    func dismissal(_ now: Date) throws -> CardAction {
      let status = CardStatus(state: .open, outbox: nil, held: nil, now: now)
      let action = MandateModule.actions(model, status).first(where: \.putsAway)
      return try #require(action)
    }
    let before = try dismissal(samples.now.addingTimeInterval(-3600))
    let after = try dismissal(samples.now)
    let pending = InboxDismissal(card: card, action: before)
    #expect(before.isNotNow && after.ends && before.id == after.id)
    #expect(pending.matches(card, before))
    #expect(!pending.matches(card, after))
    #expect(!pending.matches(card, nil))
    #expect(InboxDismissal(card: card, action: after).matches(card, after))
    var replacement = card
    replacement.body = samples.mandates[0]
    #expect(!pending.matches(replacement, before))
  }

  /// One piece of work that the owner allowed before, and the page that lists it.
  private func working() async throws -> (demo: Demo, workspace: Workspace, model: MandatesModel) {
    let (demo, workspace) = try await open(.empty)
    let made = samples.sheet([samples.mailTerm])
    await demo.daemon.turn { [now = samples.now] in
      $0.mandates = [MandateView(made.sheet, made.terms.map(\.grant), at: now.millis)]
    }
    let model = MandatesModel(host: workspace)
    await model.load()
    return (demo, workspace, model)
  }

  @Test func lessHoldsAtOnce() async throws {
    let (demo, _, model) = try await working()
    let work = try #require(model.working.first)
    var edit = MandateEdit(work)
    #expect(!edit.isChanged && edit.perDay == [work.terms[0].grant.grantId: 10])
    edit.set(5, on: work.terms[0])
    edit.set(month: 1_000_000)
    #expect(edit.dayMicro == 1_000_000, "a day costs no more than its month")
    edit.awayDays = 1
    #expect(edit.isChanged && !edit.needsSignature)
    model.edit = edit
    #expect(await model.keep(edit) == nil, "nothing to sign")
    #expect(model.problem == nil && model.edit == nil)
    let now = try #require(model.working.first)
    #expect(MandateEdit(now).perDay == edit.perDay && now.awayDays == 1)
    #expect(now.balance == MandateBalance(modelDayMicro: 1_000_000, modelMonthMicro: 1_000_000))
    #expect(now.report == work.report && now.notAfter == work.notAfter)
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })

    // Somebody else has changed it since it was looked at.
    var late = MandateEdit(work)
    late.set(3, on: work.terms[0])
    #expect(await model.keep(late) == nil)
    #expect(model.problem != nil)
    #expect(model.working.first.map { MandateEdit($0).perDay } == edit.perDay)
  }

  @Test func moreHoldsOnlyOnceItIsSigned() async throws {
    let (demo, workspace, model) = try await working()
    let work = try #require(model.working.first)
    for change: (inout MandateEdit) -> Void in [
      { $0.set(20, on: work.terms[0]) }, { $0.set(day: 5_000_000) },
      { $0.set(month: 50_000_000) }, { $0.awayDays = 30 }, { $0.notAfter += 1 },
      { $0.report = .each },
    ] {
      var edit = MandateEdit(work)
      change(&edit)
      #expect(edit.needsSignature)
    }

    var edit = MandateEdit(work)
    edit.set(50, on: work.terms[0])
    edit.awayDays = 1
    let first = try #require(await model.keep(edit))
    #expect(first.fresh.map(\.grant.perDay) == [50] && first.sheet.awayDays == 1)
    await model.load()
    #expect(model.working == [work], "asked for is not signed")
    // Another look changes the sheet that waits.
    edit.set(20, on: work.terms[0])
    let sheet = try #require(await model.keep(edit))
    #expect(sheet.id == first.id)
    await model.load()
    #expect(model.waiting.map(\.id) == [sheet.id])

    let signing = SigningModel(
      SigningItem(request: .mandate([sheet]), card: nil), workspace: workspace
    ) {}
    await signing.load()
    signing.end(of: signing.reading, isVisible: true)
    await signing.sign()
    #expect(signing.problem == nil)
    await model.load()
    #expect(model.waiting.isEmpty)
    let now = try #require(model.working.first)
    #expect(now.terms.map(\.grant.perDay) == [20] && now.awayDays == 1)
    #expect(demo.vault.state.withLock { $0.prompts.count } == 1)
  }

  /// The numbers that can be chosen, for a term with a number of uses and for one that nobody counts.
  @Test func whichNumbersCanBeChosen() {
    var term = MandateTermView(
      grant: samples.mailTerm, state: .inForce, uses: 0, usedToday: 4, leftToday: 1)
    #expect(MandateEdit.most(term) == 5, "it went down since it was signed")
    #expect(MandateEdit.numbers(for: term).last == 1000)
    term.grant.maxUses = 9
    #expect(MandateEdit.numbers(for: term) == [1, 2, 3, 5])
    term.grant.operation = "disclose"
    #expect(MandateEdit.numbers(for: term).isEmpty)
  }

  /// What waits for a signature or is due counts in "Needs you", on every screen.
  @Test func bothKindsWaitForTheOwner() async throws {
    let (demo, workspace) = try await open()
    let roster = RosterModel(workspace: workspace)
    let task = Task { await roster.follow() }
    defer { task.cancel() }
    try await eventually("the list is here") { roster.pinned.first?.toOpen != nil }
    let thread = try #require(roster.pinned.first?.toOpen?.id)
    let new: Set<CardId> = ["crd_01JZ0000000000000000000071", "crd_01JZ0000000000000000000072"]
    for (id, body) in zip(new.sorted(), [samples.mandates[0], Samples.reminder("Call")]) {
      var card = samples.card(body, id: id)
      card.threadId = thread
      await demo.daemon.add(card: card)
    }
    try await eventually("both count") { new.isSubset(of: roster.needs.map(\.id)) }
  }

  @Test func whatEndedStaysInTheListUntilItIsSignedAgain() {
    let offer = samples.sheet([samples.mailTerm], everyday: true)
    var view = MandateView(offer.sheet, offer.terms.map(\.grant), at: samples.now.millis)
    #expect(MandateWords.left(view) == "Counts under your limits for all bots")
    view.everyday = false
    #expect(MandateWords.left(view).contains("left today"))
    (view.state, view.why) = (.suspended, "time")
    let words = MandateWords.state(view, now: samples.now)
    #expect(words.hasPrefix("Ended ") && words.hasSuffix("Waits for your signature"))
  }
}
