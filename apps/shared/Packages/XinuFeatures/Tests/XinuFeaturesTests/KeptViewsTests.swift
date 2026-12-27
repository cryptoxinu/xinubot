import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The views that the owner keeps: each step goes out as it was meant, and says how to take it back.
@MainActor @Suite struct KeptViewsTests {
  private static let id = "vw_01JZ0000000000000000000001"
  private let id = Self.id
  private let host = HarnessHost()
  private let stage: Stage

  init() { stage = Stage(host: host, catalog: Catalog(registrations)) }

  private func view(
    _ n: Int = 1, _ name: String = "Trains", bot: Slug = "poppy", space: Slug = "personal",
    keptAt: Millis = 1, pin: Bool = false, home: Bool = false
  ) -> KeptView {
    KeptView(
      id: "vw_01JZ000000000000000000000\(n)", bot: bot, space: space, threadId: "thr_1",
      cardId: "crd_\(n)", name: name, title: "Trains", rev: 3, keptAt: keptAt, changedAt: 1,
      places: ViewPlaces(pin: pin, home: home, widget: false))
  }

  private func model(_ views: [KeptView]? = []) async -> KeptViewsModel {
    host.listed = views
    let model = KeptViewsModel(stage: stage)
    await model.follow()
    return model
  }

  /// What went out last, and what "Undo" would send.
  private func expect(
    _ route: String, _ body: JSONObject = [:], undo: String, _ back: JSONObject = [:],
    says words: String, _ location: SourceLocation = #_sourceLocation
  ) {
    #expect(host.sentNow.last?.route == route, sourceLocation: location)
    #expect(host.sentNow.last?.body == body, sourceLocation: location)
    #expect(stage.done?.undo?.route == undo, sourceLocation: location)
    #expect(stage.done?.undo?.body == back, sourceLocation: location)
    #expect(stage.done?.words == words, sourceLocation: location)
    #expect(stage.problem == nil, sourceLocation: location)
  }

  @Test func oneIsKeptAndLetGo() async {
    await model().keep(id, bot: "Poppy")
    expect(
      "POST /views/\(id)/keep", undo: "DELETE /views/\(id)",
      says: "Kept. It is on the page of Poppy.")
  }

  @Test func aNameIsChangedAndChangedBack() async {
    let model = await model([view()])
    await model.rename(view(), to: "  To Bergen \n")
    expect(
      "POST /views/\(id)/keep", ["name": .string("To Bergen")], undo: "POST /views/\(id)/keep",
      ["name": .string("Trains")], says: "Now called “To Bergen”.")
    // Neither no name nor the same one is a change.
    await model.rename(view(), to: "   ")
    await model.rename(view(), to: "Trains")
    #expect(host.sentNow.count == 1)
  }

  @Test func aPlaceIsGivenAndTaken() async {
    let model = await model([view()])
    await model.place(view(), .home, true, bot: "Poppy")
    expect(
      "POST /views/\(id)/places", ["home": .bool(true)], undo: "POST /views/\(id)/places",
      ["home": .bool(false)], says: "“Trains” is on Home.")
    await model.place(view(), .pin, false, bot: "Poppy")
    expect(
      "POST /views/\(id)/places", ["pin": .bool(false)], undo: "POST /views/\(id)/places",
      ["pin": .bool(true)], says: "“Trains” stands over the talks no more.")
  }

  @Test func whatIsRemovedCanComeBack() async throws {
    let model = await model([view()])
    var gone = view()
    gone.removedAt = 5
    host.answers["/views?bot=poppy&removed=true"] = try JSONEncoder().encode(
      KeptViewsAnswer(views: [gone]))
    #expect(await model.remove(view()))
    expect(
      "DELETE /views/\(id)", undo: "POST /views/\(id)/restore",
      says: "“Trains” is removed. You can bring it back for 30 days.")
    #expect(model.removed["poppy"] == [gone])
    await model.restore(gone)
    expect("POST /views/\(id)/restore", undo: "DELETE /views/\(id)", says: "“Trains” is back.")
  }

  /// "Undo" of a change goes to the version that stood before, and not to the one that the list knew.
  @Test func aVersionIsLeftAndFoundAgain() async {
    let model = await model([view()])
    host.answer = .object(["rev": .integer(8)])
    await model.makeSimpler(id)
    expect(
      "POST /views/\(id)/simpler", undo: "POST /views/\(id)/bring-back", ["rev": .integer(7)],
      says: "Made simpler. The rest is one tap away.")
    #expect(await model.bringBack(id, rev: 2, from: 8))
    expect(
      "POST /views/\(id)/bring-back", ["rev": .integer(2)], undo: "POST /views/\(id)/bring-back",
      ["rev": .integer(8)], says: "Version 2 is back.")
  }

  @Test(
    arguments: [
      (
        ["most": .integer(20), "first": .object(["id": .string("vw_2"), "name": .string("Old")])],
        "There is room for 20. Take “Old” away first."
      ),
      (["name": .string("Trains")], "Another one is called “Trains” already."),
      (["rev": .integer(3)], "It is like that already."),
    ] as [(JSONObject, String)])
  func whyItWasNotDoneIsSaid(_ details: JSONObject, _ words: String) async {
    let model = await model([view()])
    host.refusal = DaemonError.refused(
      ErrorBody(code: .conflict, message: "no", retryable: false, details: details))
    #expect(await !model.remove(view()))
    #expect(stage.problem == words && stage.done == nil)
    #expect(model.busy.isEmpty, "the next tap is taken")
  }

  @Test func withoutTheMacNothingIsClaimed() async {
    let model = await model()
    host.failure = TransportError.hostSilent
    await model.keep(id, bot: "Poppy")
    #expect(stage.done == nil && stage.problem == Words.problem(TransportError.hostSilent))
  }

  @Test func eachStandsWhereItWasPut() async {
    let model = await model([
      view(1, "Trains", keptAt: 5, home: true), view(2, "Money", bot: "mara", home: true),
      view(3, "At work", space: "work", pin: true), view(4, "Boats", pin: true),
    ])
    #expect(model.onHome.map(\.name) == ["Money", "Trains"], "in the order they were kept")
    #expect(model.pinned(to: "poppy", in: "personal").map(\.name) == ["Boats"])
    #expect(model.pinned(to: "poppy", in: "work").map(\.name) == ["At work"])
    #expect(model.views(of: "poppy").count == 3)
    #expect(model.found(" boat ").map(\.name) == ["Boats"])
    #expect(model.found("  ").isEmpty)
  }

  @Test func theVersionsAreReadAndSaid() async throws {
    let answer = ViewRevisionsAnswer(
      rev: 2,
      revisions: [
        ViewRevision(rev: 2, at: 2, by: .owner, line: "Made simpler."),
        ViewRevision(rev: 1, at: 1, by: .bot, line: ""),
      ])
    host.answers["/views/\(id)/revs"] = try JSONEncoder().encode(answer)
    let versions = ViewVersionsModel(id, stage: stage)
    await versions.read()
    #expect(versions.answer == answer && versions.problem == nil)
    #expect(KeptViewWords.by(.owner, bot: "Poppy") == "You")
    #expect(KeptViewWords.by(.bot, bot: "Poppy") == "Poppy")
    #expect(KeptViewWords.by(.code, bot: "Poppy") == nil)
    host.failure = TransportError.hostSilent
    await versions.read()
    #expect(versions.problem != nil && versions.answer == answer, "what was read stays")
  }

  #if os(macOS)
    private let bot = BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)

    @Test func theMainWindowRejoinsTheKeptWindow() async throws {
      let (demo, workspace) = try await open()
      let desk = Desk()
      desk.extras = demo.screens
      desk.stage = stage
      func main() -> WorkspaceView {
        WorkspaceView(workspace: workspace, scanner: demo.scanner, desk: desk)
      }
      let kept = view()
      let window = KeptWindowContent(
        kept, client: demo.client, workspace: workspace, desk: desk
      ) {}
      #expect(window.stage.host === workspace, "a previous workspace cannot supply the stage")
      #expect(window.stage.catalog.hasSurface(Desk.comparison))
      let reader = ViewReader.of(kept, bot: bot, window.stage)
      let timers = window.stage.timers
      #expect(main().stage === window.stage, "the kept window can be restored first")
      let reopened = main()
      #expect(ViewReader.of(kept, bot: bot, reopened.stage) === reader)
      #expect(reopened.stage.timers === timers)

      desk.rest()
      #expect(desk.stage == nil)
      let next = main()
      #expect(next.stage !== window.stage)
      let another = KeptWindowContent(
        kept, client: demo.client, workspace: workspace, desk: desk
      ) {}
      #expect(another.stage === next.stage)
    }

    @Test func theWindowSaysWhenItsOwnTapWaitsAndWhenItExpires() async throws {
      let (demo, workspace) = try await open()
      await demo.daemon.turn {
        $0.unreachable = .noInternet
        $0.cut()
      }
      try await eventually("offline") { workspace.link == .noInternet }
      let kept = view()
      try await workspace.store.keepView(Samples.shown(rev: kept.rev), of: kept.threadId)
      let window = KeptWindowContent(
        kept, client: demo.client, workspace: workspace, desk: Desk()
      ) {}
      let heard = Heard(window)
      let reader = ViewReader.of(kept, bot: bot, window.stage)
      let act = KitAct(view: kept.id, rev: kept.rev, action: "cheaper", values: [:])
      func waits() -> Bool { heard.words.contains { $0.contains("Waiting to send") } }

      reader.take(.ask(act))
      try await eventually("the ask waits") { waits() }
      let ask = try #require(try await workspace.store.outbox().first { $0.mutation.isTapOnView })
      try await workspace.store.enqueue(
        Mutation(kind: .other, route: "POST /views/\(view(2).id)/act"), id: UUID(),
        at: Date.now.millis)
      try await workspace.store.settle(ask.id, .accepted)
      try await eventually("only another view is waiting") { !waits() }

      reader.take(.step(act))
      try await eventually("the step waits") { waits() }
      let step = try #require(
        try await workspace.store.outbox().last { $0.mutation.cardId == kept.cardId })
      try await workspace.store.settle(step.id, .expired)
      try await eventually("the step did not go") {
        !waits() && heard.words.contains { $0.contains("Nothing was done.") }
      }
    }

    /// A Mac from before this says no list, and then the word "Keep" would lead nowhere.
    @Test(arguments: [false, true]) func keepStandsOnlyWhereItWorks(isKnown: Bool) async {
      let model = await model(isKnown ? [] : nil)
      let heard = Heard(KeptViewFoot(id: id, bot: bot, stage: stage).environment(model))
      #expect(heard.words.contains { $0.contains("Keep") } == isKnown)
    }

    @Test func aKeptOneSaysSo() async {
      let model = await model([view()])
      let heard = Heard(KeptViewFoot(id: id, bot: bot, stage: stage).environment(model))
      let all = heard.all
      #expect(all.contains("AXMenuButton: Kept"), "\(all)")
      #expect(!all.contains { $0.contains("Keep") }, "\(all)")
    }

    @Test func theBotsPageHasWhatIsKeptAndWhatWasRemoved() async throws {
      let model = await model([view()])
      var gone = view(2, "Boats")
      gone.removedAt = 5
      host.answers["/views?bot=poppy&removed=true"] = try JSONEncoder().encode(
        KeptViewsAnswer(views: [gone]))
      await model.readRemoved(of: "poppy")
      let heard = Heard(
        VStack { KeptViewRows(bot: bot, model: model, stage: stage, now: .now) { _ in } })
      let words = heard.words.joined(separator: "\n")
      #expect(words.contains("Trains") && words.contains("Boats"))
      #expect(words.contains("Bring back"))
    }
  #endif
}
