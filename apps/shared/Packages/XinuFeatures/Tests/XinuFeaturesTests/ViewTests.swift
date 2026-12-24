import Foundation
import Look
import Testing
import XinuCards
import XinuCardsTesting
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

import struct Look.BotLook

@testable import XinuFeatures

/// The card `view`: what is on the device first, then the daemon, and the owner's taps on their way.
@MainActor @Suite struct ViewReaderTests {
  private let host = HarnessHost()
  private let stage: Stage
  private let reader: ViewReader
  private let id = Samples.shown().id

  init() throws {
    let card = Samples().card(Samples.view)
    stage = Stage(host: host, catalog: Catalog(registrations))
    let context = CardContext(
      card: card, status: CardStatus(state: .open),
      bot: BotLook(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
    reader = ViewReader(try ViewModule.model(card), context)
  }

  private func ask(rev: Int = 1) -> KitOutgoing {
    .ask(KitAct(view: id, rev: rev, action: "cheaper", row: nil, values: ["most": .integer(80)]))
  }

  private func settle(_ what: Comment, _ holds: () -> Bool) async throws {
    try await eventually(what) { holds() }
  }

  @Test func theCopyOnTheDeviceIsShownWithoutTheDaemon() async {
    host.kept[id] = KeptView(view: Samples.shown(), state: ["most": .integer(80)])
    host.failure = TransportError.hostSilent
    await reader.follow(2)
    #expect(reader.model.view.title == "Trains to Bergen")
    #expect(reader.model.state == ["most": .integer(80)])
    #expect(reader.model.freshness == .old(.cannotReach))
    #expect(!reader.isMissing)
  }

  @Test func theCopyIsNotReadAgainWhenItIsTheNewest() async {
    host.kept[id] = KeptView(view: Samples.shown())
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.model.freshness == .fresh)
  }

  @Test func withoutACopyItsWordsStandThere() async {
    host.failure = TransportError.hostSilent
    await reader.follow(1)
    #expect(reader.isMissing)
    host.failure = nil
    host.views[id] = Samples.shown()
    await reader.follow(1)
    #expect(!reader.isMissing && reader.model.freshness == .fresh)
  }

  @Test func aNewerRevisionLeavesWhatTheOwnerChose() async {
    host.kept[id] = KeptView(view: Samples.shown(), state: ["most": .integer(80)])
    host.views[id] = Samples.shown(rev: 2, first: "7:58, direct")
    await reader.follow(2)
    #expect(reader.model.view.rev == 2)
    #expect(reader.model.state == ["most": .integer(80)])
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

  @Test(arguments: [
    (ViewHeld.Why.atWork, "Still at your last tap. Nothing was sent."),
    (.tooMany, "That was a lot of taps. Try again in an hour."),
  ]) func aTapThatIsHeldIsSaid(_ why: ViewHeld.Why, _ words: String) async throws {
    host.answer = .object(["held": .object(["why": .string(why.rawValue)])])
    reader.take(ask())
    try await settle("said") { reader.model.said != nil }
    #expect(reader.model.said == words)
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

  @Test func aChangeCanBeUndoneForHalfAMinute() async throws {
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

  @Test func theControlsAreKeptOnTheDevice() async throws {
    host.kept[id] = KeptView(view: Samples.shown())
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
      bot: BotLook(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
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

    // The Mac goes to sleep, and the view is still there.
    await demo.daemon.turn { $0.unreachable = .hostSilent }
    #expect(try await workspace.store.view(id)?.view == next)
  }
}
