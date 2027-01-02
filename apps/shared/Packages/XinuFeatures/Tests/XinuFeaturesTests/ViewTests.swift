import Foundation
import Look
import Testing
import XinuCardsTesting
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The card `view`: what is on the device first, then the daemon, and the owner's taps on their way.
@MainActor @Suite struct ViewReaderTests {
  private let host = HarnessHost()
  private let stage: Stage
  private let reader: ViewReader
  private let card: CardRecord
  private let id = Samples.shown().id

  init() throws {
    card = Samples().card(Samples.view, fallback: "Trains to Bergen\n8:12, direct")
    stage = Stage(host: host, catalog: Catalog(registrations))
    let context = CardContext(
      card: card, status: CardStatus(state: .open),
      bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
    reader = ViewReader(try ViewModule.model(card), context)
  }

  private func ask(rev: Int = 1) -> KitOutgoing {
    .ask(KitAct(view: id, rev: rev, action: "cheaper", row: nil, values: ["most": .integer(80)]))
  }

  private func settle(_ what: Comment, _ holds: () -> Bool) async throws {
    try await eventually(what) { holds() }
  }

  @Test func theCopyOnTheDeviceIsShownWithoutTheDaemon() async {
    host.kept[id] = ViewCopy(view: Samples.shown(), state: ["most": .integer(80)])
    host.failure = TransportError.hostSilent
    await reader.follow(2)
    #expect(reader.model.view.title == "Trains to Bergen")
    #expect(reader.model.state == ["most": .integer(80)])
    #expect(reader.model.freshness == .old(.cannotReach))
    #expect(!reader.isMissing)
  }

  @Test func theCopyIsNotReadAgainWhenItIsTheNewest() async {
    host.kept[id] = ViewCopy(view: Samples.shown())
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.model.freshness == .fresh)
  }

  @Test func aReadyPageThatHadNoRowsIsReadAgainWhenOpened() async {
    var empty = Samples.shown()
    empty.ready = "money"
    empty.sources = []
    host.kept[id] = ViewCopy(view: empty)
    host.views[id] = withRows(rev: 2)
    await reader.follow(1)
    #expect(host.reads == 1 && reader.model.view.rev == 2)
  }

  private func withRows(rev: Int = 1, of name: Source.Name = .tracker, _ query: JSONObject = [:])
    -> KitView
  {
    var view = Samples.shown(rev: rev)
    view.sources = [Source(id: "runs", name: name, query: query)]
    return view
  }

  /// Nobody tells of a new day or of a file that was saved, so the copy alone would stand as fresh.
  @Test func aViewWithRowsOfASourceIsReadAnewWhenItIsOpened() async {
    let start = ContinuousClock.now
    reader.instant = { start }
    host.kept[id] = ViewCopy(view: withRows())
    host.views[id] = withRows()
    await reader.follow(1)
    #expect(host.reads == 1 && reader.model.freshness == .fresh)
    await reader.follow(1)
    #expect(host.reads == 1, "it was read a moment ago")
    reader.instant = { start + .seconds(60) }
    await reader.follow(1)
    #expect(host.reads == 2)
    reader.instant = { start + .seconds(120) }
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.model.freshness == .old(.cannotReach))
  }

  @Test(
    arguments: [
      (Source.Name.tracker, ["tracker": .string("runs")], "The tracker “runs” could not be read."),
      (.file, ["file": .string("files/in/shops.csv")], "The file “shops.csv” could not be read."),
      (.file, ["file": .string("a1b2c3")], "Its file could not be read."),
      (.reminders, [:], "Your reminders could not be read."),
      (.unknown("later"), [:], "What it shows could not be read."),
    ] as [(Source.Name, JSONObject, String)])
  func aSourceThatCannotBeReadIsNamed(_ name: Source.Name, _ query: JSONObject, _ words: String)
    async
  {
    host.views[id] = withRows(of: name, query)
    host.unread = ["runs"]
    await reader.follow(1)
    #expect(reader.model.freshness == .old(.because(words)))
    #expect(reader.model.view.title == "Trains to Bergen", "all of it stands as it was")
    host.unread = nil
    reader.readsAgainAfter = .zero
    await reader.follow(1)
    #expect(reader.model.freshness == .fresh)
  }

  @Test func aNewSourceCanFailBeforeItAppearsOnThePage() async {
    var empty = Samples.shown()
    empty.ready = "money"
    empty.sources = []
    empty.asOf = 100
    host.views[id] = empty
    host.unread = ["payments"]
    await reader.follow(1)
    #expect(reader.model.freshness == .old(.because("Your payments could not be read.")))
    #expect(reader.model.view.asOf == 100)
    reader.readsAgainAfter = .zero
    host.unread = ["unknown"]
    await reader.follow(1)
    #expect(reader.model.freshness == .old(.because("What it shows could not be read.")))
    host.unread = []
    await reader.follow(1)
    #expect(reader.model.freshness == .fresh)
  }

  @Test func withoutACopyItsWordsStandThere() async {
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.isMissing)
    #expect(reader.fallback(card) == "Trains to Bergen\n8:12, direct")
    await reader.follow(2)
    #expect(reader.fallback(card) == nil, "the card still names the first revision")
    host.failure = nil
    host.views[id] = Samples.shown(rev: 2)
    await reader.follow(2)
    #expect(!reader.isMissing && reader.model.freshness == .fresh)
  }

  @Test func aNewerRevisionLeavesWhatTheOwnerChose() async {
    host.kept[id] = ViewCopy(view: Samples.shown(), state: ["most": .integer(80)])
    host.views[id] = Samples.shown(rev: 2, first: "7:58, direct")
    await reader.follow(2)
    #expect(reader.model.view.rev == 2)
    #expect(reader.model.state == ["most": .integer(80)])
  }

  /// The revision is the same, so without this the old words would stand there until somebody opens the talk anew.
  @Test func wordsThatWentLeaveAnOpenView() async {
    var before = Samples.shown()
    before.title = "Trains to 4471"
    host.views[id] = before
    await reader.follow(1)
    #expect(reader.model.view.title == "Trains to 4471")
    host.dropped = [id]
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.isMissing && reader.model.view.title.isEmpty && reader.model.view.blocks.isEmpty)
    #expect(reader.fallback(card) == nil)
    host.failure = nil
    host.views[id] = Samples.shown()
    await reader.follow(1)
    #expect(reader.model.view.title == "Trains to Bergen" && !reader.isMissing)
    #expect(reader.model.freshness == .fresh)
  }

  @Test func aTapGoesWithItsRevisionAndWhatStandsInTheControls() async throws {
    host.views[id] = Samples.shown()
    await reader.follow(1)
    reader.take(ask())
    try await settle("sent") { !host.sentNow.isEmpty }
    let sent = try #require(host.sentNow.first)
    #expect(sent.route == "POST /views/\(id)/act")
    #expect(sent.body["rev"] == .integer(1) && sent.body["action"] == .string("cheaper"))
    #expect(sent.body["values"] == .object(["most": .integer(80)]))
    #expect(host.queued.isEmpty && reader.model.said == nil)
  }

  @Test func withoutAConnectionTheTapWaitsLikeEveryAnswer() async throws {
    host.link = .noInternet
    reader.take(ask())
    try await settle("queued") { !host.queued.isEmpty }
    #expect(host.queued.first?.cardId == Samples().card(Samples.view).id)
    #expect(host.sentNow.isEmpty)
  }

  /// Yesterday's wish starts nothing today, and the card says that nothing was done (R-416).
  @Test func aTapThatWaitedADayIsNotSent() async throws {
    host.link = .noInternet
    let now = Date.now.millis
    reader.take(ask())
    try await settle("queued") { !host.queued.isEmpty }
    let hour: Millis = 3_600_000
    let store = try Store(.memory, of: "one")
    try await store.enqueue(#require(host.queued.first), id: UUID(), at: now)
    #expect(try await store.nextToSend(at: now + 23 * hour) != nil)
    #expect(try await store.nextToSend(at: now + 25 * hour) == nil)
    let state = try await store.outbox().first?.state
    #expect(state == .expired)
    #expect(
      Words.status(
        Samples().card(Samples.view), CardStatus(state: .open, outbox: state), thisDevice: nil)
        == "Your answer was not sent in time. Nothing was done.")
  }

  @Test(arguments: [
    (ViewHeld.Why.atWork, "Still at your last tap. Nothing was sent."),
    (.tooMany, "That was a lot of taps. Try again in an hour."),
  ]) func aTapThatIsHeldIsSaid(_ why: ViewHeld.Why, _ words: String) async throws {
    host.answer = .object(["held": .object(["why": .string(why.rawValue)])])
    reader.take(ask())
    try await settle("said") { reader.model.said != nil }
    #expect(reader.model.said == words)
    // One that waited in the outbox says the same under its card.
    #expect(Words.refusal(ErrorCode(rawValue: why.rawValue)) == words)
  }

  /// The card still says revision 1 and nobody has told this device of another. An old one never stands as fresh.
  @Test func theNewestIsShownThoughNobodyToldOfIt() async {
    host.views[id] = Samples.shown()
    host.views[id] = Samples.shown(rev: 3)
    host.tellsOfRevisions = false
    await reader.follow(1)
    #expect(reader.model.view.rev == 3 && reader.model.freshness == .fresh)
  }

  /// The host says which one is the newest, so the reason is right also where the view cannot be read.
  @Test func aConflictIsSaidAlsoWhenTheNewOneCannotBeRead() async throws {
    host.views[id] = Samples.shown()
    await reader.follow(1)
    host.views[id] = nil
    host.refusal = DaemonError.refused(
      ErrorBody(
        code: .conflict, message: "rev 2", retryable: false, details: ["rev": .integer(2)]))
    reader.take(ask())
    try await settle("said") { stage.problem != nil }
    #expect(stage.problem == Words.refusal(.conflict))
    #expect(reader.model.view.rev == 1 && reader.model.freshness == .old(.cannotReach))
  }

  @Test func aTapOnAnOldRevisionShowsTheNewOne() async throws {
    host.views[id] = Samples.shown()
    await reader.follow(1)
    host.views[id] = Samples.shown(rev: 2)
    host.refusal = DaemonError.refused(
      ErrorBody(code: .conflict, message: "rev 2 at /views/act", retryable: false))
    reader.take(ask())
    try await settle("read again") { reader.model.view.rev == 2 }
    // What the owner reads is a sentence of the app, never the words of the daemon.
    #expect(stage.problem == Words.refusal(.conflict))
  }

  /// Nothing changed, so nothing may say so.
  @Test func aRefusalOfTheSameRevisionIsNotCalledAChange() async throws {
    host.views[id] = Samples.shown()
    await reader.follow(1)
    host.refusal = DaemonError.refused(
      ErrorBody(code: .conflict, message: "not in force", retryable: false))
    reader.take(ask())
    try await settle("said") { stage.problem != nil }
    #expect(stage.problem == Words.refusal(.unknown("")))
  }

  @Test func aRefusedTapIsNotSentAgain() async throws {
    host.views[id] = Samples.shown()
    await reader.follow(1)
    host.views[id] = Samples.shown(rev: 2)
    host.refusal = DaemonError.refused(
      ErrorBody(code: .conflict, message: "rev 2", retryable: false))
    reader.take(ask())
    try await settle("read again") { stage.problem != nil }
    await reader.follow(2)
    #expect(reader.model.view.rev == 2)
    #expect(host.tries == 1 && host.sentNow.isEmpty && host.queued.isEmpty)
  }

  @Test func theBotIsToldWhichRowWasTapped() async throws {
    reader.take(.ask(KitAct(view: id, rev: 1, action: "cheaper", row: "noon", values: [:])))
    try await settle("sent") { !host.sentNow.isEmpty }
    #expect(host.sentNow.first?.body["row"] == .string("noon"))
    reader.take(ask())
    try await settle("sent") { host.sentNow.count == 2 }
    #expect(host.sentNow.last?.body["row"] == nil)
  }

  /// The card behind a page shows what the owner did on the page.
  @Test func theCardAndThePageHaveOneReader() async throws {
    let card = Samples().card(Samples.view)
    let context = CardContext(
      card: card, status: CardStatus(state: .open),
      bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
    let body = try ViewModule.model(card)
    let first = ViewReader.of(body, context)
    #expect(ViewReader.of(body, context) === first)
    host.views[id] = Samples.shown()
    async let page: Void = first.follow(1)
    async let talk: Void = first.follow(1)
    _ = await (page, talk)
    #expect(host.reads == 1)
  }

  @Test func aMissedRemovalHidesTheCardAndTheCopyUntilRestored() async {
    let gone = DaemonError.refused(ErrorBody(code: .notFound, message: "none", retryable: false))
    host.failure = gone
    await reader.follow(1)
    #expect(reader.missing == .because(Words.refusal(.notFound)))
    #expect(reader.fallback(card) == nil)
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.fallback(card) == nil)
    host.failure = nil
    host.views[id] = Samples.shown()
    await reader.follow(1)
    #expect(reader.model.view.title == "Trains to Bergen")
    host.failure = gone
    await reader.follow(2)
    #expect(reader.missing == .because(Words.refusal(.notFound)))
    #expect(reader.model.view.title.isEmpty && reader.model.view.blocks.isEmpty)
    #expect(reader.fallback(card) == nil)
    host.failure = nil
    await reader.follow(1)
    #expect(!reader.isMissing && reader.model.view.title == "Trains to Bergen")
  }

  @Test(arguments: [
    ("0000001866747970", "6d703432", "Clip.mp4"), ("0000001466747970", "71742020", "Clip.mov"),
    ("89504e470d0a1a0a", "0000000d", "Picture.png"),
    ("ffd8ffe000104a46", "49460001", "Picture.jpg"),
  ]) func aClipOpensAsAClip(_ first: String, _ rest: String, _ name: String) {
    let hex = Array(first + rest)
    let bytes = stride(from: 0, to: hex.count, by: 2).compactMap {
      UInt8(String(hex[$0...($0 + 1)]), radix: 16)
    }
    #expect(ShownPicture.name(of: Data(bytes)) == name)
  }

  /// The offer stands longer here, so that a slow machine does not end it. The test after this one has the real time.
  @Test func aChangeCanBeUndone() async throws {
    reader.undoTime = .seconds(3600)
    host.views[id] = Samples.shown(rev: 2)
    host.changed = ViewLastChange(at: Date.now.millis, line: "Added the 14:05")
    await reader.follow(2)
    #expect(reader.model.changed == "Added the 14:05")
    reader.take(.undo)
    try await settle("asked to undo") { !host.queued.isEmpty }
    let answer = host.queued.first?.body["answer"]
    #expect(answer == .object(["action": .string("undo_change"), "rev": .integer(2)]))
    #expect(reader.model.changed == nil)
  }

  @Test func anOldChangeIsNotOffered() async {
    host.views[id] = Samples.shown(rev: 2)
    host.changed = ViewLastChange(at: (Date.now - 31).millis, line: "Added the 14:05")
    await reader.follow(2)
    #expect(reader.model.changed == nil)
  }

  @Test func undoStopsWhenTheCardGoesEvenIfTheViewStays() async {
    reader.undoTime = .seconds(3600)
    host.views[id] = Samples.shown(rev: 2)
    host.changed = ViewLastChange(at: Date.now.millis, line: "Added the 14:05")
    await reader.follow(2)
    #expect(reader.model.changed != nil && reader.undo != nil)
    host.changed = nil
    host.views[id] = Samples.shown(rev: 3)
    await reader.follow(3)
    #expect(reader.model.changed == nil && reader.undo == nil)
  }

  @Test func theControlsAreKeptOnTheDevice() async throws {
    host.kept[id] = ViewCopy(view: Samples.shown())
    reader.keep(["most": .integer(60)])
    reader.keep(["most": .integer(55)])
    try await settle("kept") { host.kept[id]?.state == ["most": .integer(55)] }
  }
}

/// The same through the whole app: the talk, the client library and a daemon.
@MainActor @Suite struct ViewInTheApp {
  /// What a bot made to be looked at has a place of its own; a draft is changed in a sheet over the talk.
  @Test func aViewOpensAsAPageAndADraftAsASheet() async {
    let samples = Samples()
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let view = samples.card(Samples.view)
    stage.open(view)
    #expect(stage.page == view.id && stage.opened == nil)
    stage.page = nil
    let draft = samples.fixtures(.draft)[0].card
    await stage.perform(.open(surface: Stage.cardSurface, ["id": draft.id]), card: draft)
    #expect(stage.opened == draft.id && stage.page == nil)
  }

  @Test func aViewIsReadKeptAndTapped() async throws {
    let (demo, workspace) = try await open(.card(.view))
    let id = Samples.shown().id
    let catalog = Catalog(registrations)
    var found: CardRecord?
    for await content in workspace.store.observeRoster() {
      guard let thread = content.threads.first?.thread.id else { continue }
      found = try await workspace.store.thread(thread).cards.first { $0.kind == "view" }
      if found != nil { break }
    }
    let card = try #require(found)
    #expect(catalog.kinds.contains("view"))

    let stage = Stage(host: workspace, catalog: catalog)
    let context = CardContext(
      card: card, status: CardStatus(state: .open),
      bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
    let reader = ViewReader(try ViewModule.model(card), context)
    let follow = Task { await reader.follow(1) }
    defer { follow.cancel() }
    try await eventually("the view is read") { reader.model.view.rev == 1 }
    #expect(try await workspace.store.view(id)?.view == Samples.shown())

    reader.take(
      .ask(KitAct(view: id, rev: 1, action: "cheaper", row: nil, values: [:])))
    try await eventually("the daemon has the tap") { await demo.daemon.taps.count == 1 }

    // The bot changes the view while the owner looks at it.
    let next = Samples.shown(rev: 2, first: "7:58, direct")
    await demo.daemon.show(next, card: card.id, in: card.threadId, changed: "The first one is new")
    try await eventually("the change is there") { reader.model.view.rev == 2 }
    #expect(reader.model.changed == "The first one is new")

    // The Mac comes back from a backup of before that change, and has another view under the first revision.
    let earlier = Samples.shown(rev: 1, first: "6:10, direct")
    let device = workspace.deviceId
    await demo.daemon.turn {
      $0.show(earlier, card: card.id, in: card.threadId)
      $0.restore(for: device)
    }
    try await eventually("the earlier one is there") { reader.model.view.rev == 1 }
    #expect(reader.model.freshness == .fresh)

    // The Mac goes to sleep, and the view is still there.
    await demo.daemon.turn { $0.unreachable = .hostSilent }
    #expect(try await workspace.store.view(id)?.view == earlier)
  }
}
