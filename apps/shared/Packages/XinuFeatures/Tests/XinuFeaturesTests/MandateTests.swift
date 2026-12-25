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
    guard case .mandate(let sheets) = model.content else { return #expect(Bool(false)) }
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
      if case .mandate(let sheets) = model.content { sheets.count == 1 } else { false }
    }
    #expect(!model.canSign)
    let forged = samples.mandates[5]
    await demo.daemon.update(id) { $0.body = forged }
    try await eventually("refused") { if case .refused = model.content { true } else { false } }
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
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
    let lines = GrantWords.lines(term, bot: "Sage", now: samples.now, saysCovers: true)
    #expect(lines[0] == "Send a message to whoever wrote to you first, from me@example.com")
    for line in [
      "At most 10 a day", "The same text to at most 5 people a day",
      GrantWords.sentence(.firstContact), GrantWords.sentence(.invitation),
    ] { #expect(lines.contains(line), "\(line)") }
    let subjects: [(Subject, String)] = [
      (.people(PeopleClass(account: "a", handles: ["m", "t"])), "to any of m, t, from a"),
      (
        .recipients(RecipientsSubject(account: "a", handles: ["m", "t"])), "to exactly m, t, from a"
      ),
      (.domain(DomainClass(account: "a", domain: "d.example")), "to anyone at d.example, from a"),
      (.job(JobSubject(bot: "sage", name: "n")), "for the job “n” of sage"),
    ]
    for (subject, words) in subjects { #expect(GrantWords.subject(subject) == words) }
    for condition in Condition.allCases {
      #expect(GrantWords.sentence(condition).hasPrefix("Also "))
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
    guard case .mandate(let first) = model.content else { return #expect(Bool(false)) }
    model.set(first[0].fresh[0], .tainted, true)
    model.end(of: model.reading, isVisible: true)
    await model.setMost(50, on: first[0].fresh[0])
    #expect(model.problem == nil && !model.canSign, "the new one was not read yet")
    guard case .mandate(let sheets) = model.content else { return #expect(Bool(false)) }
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
    #expect(MandateWords.title(gone, bot: "Sage", now: now) == "Sign again what Sage may do alone")
    #expect(MandateWords.signer(gone, now: now)?.hasPrefix("“Old iPhone” signed this") == true)
    #expect(MandateWords.title(ended, bot: "Sage", now: now) == "What Sage did alone has ended")
    let early = now.addingTimeInterval(-60 * 60)
    #expect(MandateWords.title(ended, bot: "Sage", now: early) == "Go on with what Sage does alone")
    for offer in [gone, ended] {
      #expect(MandateWords.rests(offer, now: now)?.contains("ends it for good") == true)
    }
    #expect(MandateWords.rests(ended, now: early) == nil)

    // An everyday list has no amount of its own (MA-3), and a limit is named for whom it holds (MA-16).
    var sheet = samples.sheet([samples.mailTerm], everyday: true)
    #expect(MandateWords.balance(sheet.sheet) == "Counts under your limits for all bots")
    sheet.sheet.everyday = false
    #expect(MandateWords.balance(sheet.sheet).hasPrefix("At most $2.00 a day"))
    sheet.bounds = [
      MandateBound(field: "balance.modelDayMicro", value: 1_000_000, limit: "bot_day:sage"),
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
    let lines = GrantWords.lines(term, bot: "Sage", now: now, saysCovers: true)
    #expect(lines.contains("Any number a day"))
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
