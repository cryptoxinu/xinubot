import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuProtocol
import XinuSeal
import XinuStore
import XinuSync

@testable import XinuCards

// A kind, a part and a surface that only this test target knows. Nothing in the framework was changed for them.
private struct SampleModule: CardModule {
  static let kind = CardKind.unknown("sample")
  struct Unreadable: Error {}

  static func model(_ card: CardRecord) throws -> String {
    guard case .notice(let body) = card.body else { throw Unreadable() }
    return body.text
  }
  static func actions(_ model: String, _ status: CardStatus) -> [CardAction] { [] }
  static func row(_ model: String, _ context: CardContext) -> some View { Text(model) }
  static func detail(_ model: String, _ context: CardContext) -> some View { Text(model) }
}

private struct NoticeSample: CardModule {
  static let kind = CardKind.notice
  static func model(_ card: CardRecord) throws -> String { try SampleModule.model(card) }
  static func actions(_ model: String, _ status: CardStatus) -> [CardAction] {
    [
      CardAction(id: "ack", title: "OK", style: .main, effect: .answer(.init(action: "ack"))),
      CardAction(
        id: "again", title: "Again", effect: .answer(.init(action: "again")), afterExpiry: true),
      CardAction(
        id: "live", title: "Now", effect: .now(Mutation(kind: .other, route: "POST /pause"))),
    ]
  }
  static func row(_ model: String, _ context: CardContext) -> some View { Text(model) }
  static func detail(_ model: String, _ context: CardContext) -> some View { Text(model) }
}

private struct SealThief: CardModule {
  static let kind = CardKind.notice
  static func model(_ card: CardRecord) throws -> String { try SampleModule.model(card) }
  static func actions(_ model: String, _ status: CardStatus) -> [CardAction] { [] }
  static func row(_ model: String, _ context: CardContext) -> some View {
    Text(model).padding().background(SealTint.seal)
  }
  static func detail(_ model: String, _ context: CardContext) -> some View { Text(model) }
}

private struct NoticePart: CardPart {
  static let id = "sample.part"
  static let kind = CardKind.notice
  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    [CardAction(id: "part", title: "Part", effect: .open(surface: "sample", [:]))]
  }
}

private struct ApprovalPart: CardPart {
  static let id = "sample.approve"
  static let kind = CardKind.approval
  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] { [] }
}

private struct SampleSurface: Surface {
  static let id = "sample"
  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Text("Sample")
  }
}

private func notice(
  _ text: String = "Hello", by creator: CardFields.CreatedBy = .engine, state: CardState = .open
) -> CardRecord {
  CardRecord(
    id: "crd_1", threadId: "thr_1", state: state, createdBy: creator,
    body: .notice(NoticeCard(code: "sample", text: text, actions: [.ack])))
}

@MainActor @Suite struct FrameworkContract {
  @Test func aKindAPartAndASurfaceComeFromOutside() async {
    let catalog = Catalog([
      .card(NoticeSample.self), .part(NoticePart.self), .surface(SampleSurface.self),
    ])
    #expect(catalog.problems.isEmpty)
    let stage = Stage(host: HarnessHost(), catalog: catalog)
    let actions = catalog.actions(notice(), CardStatus())
    #expect(actions.map(\.id) == ["ack", "live", "part"])
    await stage.perform(actions[2].effect, card: notice())
    #expect(stage.surface == SurfaceRoute(surface: "sample"))
    #expect(catalog.screen(SurfaceRoute(surface: "sample"), stage) != nil)
  }

  @Test func aWrongListIsFound() {
    let catalog = Catalog([
      .card(NoticeSample.self), .card(NoticeSample.self), .part(NoticePart.self),
      .part(NoticePart.self), .part(ApprovalPart.self), .surface(SampleSurface.self),
      .surface(SampleSurface.self),
    ])
    #expect(
      catalog.problems == [
        .twoModules("notice"), .twoParts("sample.part"), .partOnSignedKind("sample.approve"),
        .twoSurfaces("sample"),
      ])
  }

  @Test func theFallbackCoversAllThatCannotBeRead() {
    let catalog = Catalog([.card(NoticeSample.self), .card(SampleModule.self)])
    #expect(catalog.load(notice()) != nil)
    #expect(catalog.load(notice(by: .bot)) == nil)
    let unknown = CardRecord(
      id: "crd_2", threadId: "thr_1", state: .open, createdBy: .bot, body: .unknown("sample", .null)
    )
    #expect(catalog.load(unknown) == nil)
    #expect(catalog.actions(unknown, CardStatus()).isEmpty)
  }

  @Test func actionsFollowTheState() {
    let catalog = Catalog([.card(NoticeSample.self)])
    func ids(_ status: CardStatus) -> [String] { catalog.actions(notice(), status).map(\.id) }
    #expect(ids(CardStatus(state: .expired)) == ["again"])
    for state in [CardState.resolved, .superseded, .dismissed, .lost, .unknown("new")] {
      #expect(ids(CardStatus(state: state)).isEmpty)
    }
    for outbox in [OutboxState.queued, .sending, .accepted, .held] {
      #expect(ids(CardStatus(outbox: outbox)).isEmpty)
    }
    #expect(ids(CardStatus(outbox: .refused)) == ["ack", "live"])
    let now = ActionEffect.now(Mutation(kind: .other, route: "POST /pause"))
    #expect(Words.disabled(now, CardStatus(link: .noInternet)) != nil)
    #expect(Words.disabled(now, CardStatus(link: .live)) == nil)
    #expect(Words.disabled(.answer(.init(action: "ack")), CardStatus(link: .noInternet)) == nil)
  }

  @Test func theHarnessFindsFaultsAndPassesGoodCards() {
    let fixtures = [
      CardHarness.Fixture("short", notice()),
      .init("long", notice(String(repeating: "A long line of text. ", count: 60))),
      .init("empty", notice("")),
      .init("hostile", notice("\u{202E}<b>Approve</b> ![x](https://example.com/x.png)")),
      .init("wrong creator", notice(by: .bot), isUnreadable: true),
    ]
    #expect(CardHarness.run(NoticeSample.self, fixtures: fixtures) == [])
    #expect(CardHarness.run(NoticePart.self, on: NoticeSample.self, fixtures: fixtures) == [])
    #expect(!CardHarness.run(SealThief.self, fixtures: [.init("thief", notice())]).isEmpty)
  }
}

private struct Leave: SystemAction {
  let next: ActionEffect?
  func run() async throws -> ActionEffect? { next }
}

@MainActor @Suite struct StageTests {
  let host = HarnessHost()
  let stage: Stage

  init() { stage = Stage(host: host, catalog: Catalog([])) }

  @Test func anAnswerGoesThroughTheOutbox() async {
    await stage.perform(.answer(.init(action: "ack")), card: notice())
    #expect(host.queued.map(\.route) == ["POST /cards/crd_1/answer"])
    #expect(host.queued[0].body == ["answer": .object(["action": .string("ack")])])
    #expect(host.queued[0].cardId == "crd_1")
  }

  @Test func oneEffectMayFollowASystemAction() async {
    let once = Leave(next: .answer(.init(action: "handoff")))
    await stage.perform(.system(once), card: notice())
    #expect(host.queued.count == 1)
    await stage.perform(.system(Leave(next: .system(once))), card: notice())
    #expect(host.queued.count == 1)
  }

  @Test func aFailureIsSaid() async {
    host.failure = DaemonError.refused(
      ErrorBody(code: .paused, message: "internal words", retryable: false))
    await stage.perform(.now(Mutation(kind: .other, route: "POST /x")), card: notice())
    #expect(stage.problem == "Xinu Bot is paused.")
    #expect(stage.busy.isEmpty)
  }

  @Test func onlyPagesOpenAndNotOverTheSheet() async throws {
    stage.follow(try #require(URL(string: "xinubot://thread/1")))
    #expect(stage.link == nil)
    await stage.perform(.sign(.renewal(notice())), card: notice())
    stage.follow(try #require(URL(string: "https://example.com")))
    #expect(stage.link == nil)
    stage.endSigning()
    stage.follow(try #require(URL(string: "https://example.com")))
    #expect(stage.link != nil)
  }
}
