import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol
import XinuSeal
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuCardsTesting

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

/// A page of its own that is high enough and shows nothing.
private struct Blank: CardModule {
  static let kind = CardKind.notice
  static let look = CardLook.bare
  static func model(_ card: CardRecord) throws -> String { try SampleModule.model(card) }
  static func actions(_ model: String, _ status: CardStatus) -> [CardAction] { [] }
  static func row(_ model: String, _ context: CardContext) -> some View {
    Text(model).frame(height: 40)
  }
  static func detail(_ model: String, _ context: CardContext) -> some View {
    Color.clear.frame(height: 200)
  }
}

/// Draws below its own content, where the framework has the state and the actions.
private struct Intruder: CardModule {
  static let kind = CardKind.notice
  static func model(_ card: CardRecord) throws -> String { try SampleModule.model(card) }
  static func actions(_ model: String, _ status: CardStatus) -> [CardAction] {
    [CardAction(id: "ack", title: "OK", effect: .answer(.init(action: "ack")))]
  }
  static func row(_ model: String, _ context: CardContext) -> some View {
    Text(model).background(alignment: .topLeading) {
      SealTint.seal.frame(width: 60, height: 20).offset(y: 40)
    }
  }
  static func detail(_ model: String, _ context: CardContext) -> some View { row(model, context) }
}

/// It brings its own shape, with a line and a shadow.
private struct ShapedSample: CardModule {
  static let kind = CardKind.notice
  static let look = CardLook.bare
  static func model(_ card: CardRecord) throws -> String { try SampleModule.model(card) }
  static func actions(_ model: String, _ status: CardStatus) -> [CardAction] { [] }
  static func row(_ model: String, _ context: CardContext) -> some View {
    Text(model).padding().ground(.card)
  }
  static func detail(_ model: String, _ context: CardContext) -> some View { row(model, context) }
}

/// A list of nested parts, drawn for the width, the text size and the look it is given.
private struct NestedSample: CardModule {
  static let kind = CardKind.notice
  @MainActor static var seen: [(width: CGFloat, textSize: DynamicTypeSize, bot: String)] = []

  struct Part: Sendable {
    let words: String
    var parts: [Part] = []
  }
  static func model(_ card: CardRecord) throws -> [Part] {
    [Part(words: "One", parts: [Part(words: "Two", parts: [Part(words: "Three")])])]
  }
  static func actions(_ model: [Part], _ status: CardStatus) -> [CardAction] { [] }
  static func row(_ model: [Part], _ context: CardContext) -> some View {
    seen.append((context.width, context.textSize, context.bot.slug))
    return Nest(parts: model)
  }
  static func detail(_ model: [Part], _ context: CardContext) -> some View { row(model, context) }

  private struct Nest: View {
    let parts: [Part]
    var body: some View {
      VStack(alignment: .leading) {
        ForEach(parts, id: \.words) { part in
          Text(part.words)
          if !part.parts.isEmpty { AnyView(Nest(parts: part.parts)).padding(.leading) }
        }
      }
    }
  }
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

private struct SampleLine: MessageLineKind {
  static let event = "sample.kept"
  static func line(_ payload: JSONObject) -> MessageLine? {
    guard case .string(let message)? = payload["messageId"], payload["undone"] == nil else {
      return nil
    }
    return MessageLine(
      "Noted", undo: Mutation(kind: .other, route: "POST /sample/\(message)/undo"),
      opens: SurfaceRoute(surface: "sample"))
  }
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

  /// On the phone the whole card and the screen are sheets of one view, and the system shows one at a time.
  @Test func aScreenThatAWholeCardOpensTakesItsPlace() async {
    let stage = Stage(host: HarnessHost(), catalog: Catalog([.surface(SampleSurface.self)]))
    stage.open("crd_1", in: "thr_1")
    await stage.perform(.open(surface: "not there", [:]), card: notice())
    #expect(stage.opened == "crd_1")
    await stage.perform(.open(surface: "sample", [:]), card: notice())
    #expect(stage.surface == SurfaceRoute(surface: "sample"))
    #expect(stage.opened == nil && stage.openedThread == nil)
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

  /// The framework knows neither the event nor its words.
  @Test func aLineUnderAMessageComesFromItsEvent() {
    let catalog = Catalog([.line(SampleLine.self), .line(SampleLine.self)])
    #expect(catalog.problems == [.twoLines("sample.kept")])
    #expect(catalog.lineEvents == ["sample.kept"])
    func event(_ seq: Int, _ message: String, undone: Bool = false) -> EventFrame {
      var payload: JSONObject = ["messageId": .string(message)]
      if undone { payload["undone"] = .bool(true) }
      return EventFrame(
        seq: seq, threadId: "thr_1", tseq: nil, at: 1,
        payload: .unknown("sample.kept", .object(payload)))
    }
    let lines = catalog.lines([
      event(1, "msg_1"), event(2, "msg_2"), event(3, "msg_1", undone: true),
    ])
    #expect(lines.keys.sorted() == ["msg_2"])
    #expect(lines["msg_2"]?.map(\.words) == ["Noted"])
    #expect(lines["msg_2"]?.first?.undo?.route == "POST /sample/msg_2/undo")
  }

  private func draw<M: CardModule>(
    _ module: M.Type, _ look: CardHarness.Look, isBounded: Bool = true, around: CGFloat = 0
  ) -> CGImage? {
    var frame = CardFrame(
      card: notice(), status: CardStatus(), bot: BotFace(slug: "sage", name: "Sage"),
      stage: Stage(host: HarnessHost(), catalog: Catalog([.card(module)])), fullScreen: look.full)
    frame.isBounded = isBounded
    return CardHarness.picture(frame.padding(around), look)
  }

  @Test(arguments: [false, true]) func aModuleDrawsInItsBoxOnly(full: Bool) throws {
    let look = CardHarness.Look(scheme: .light, size: .large, full: full)
    let loose = try #require(draw(Intruder.self, look, isBounded: false))
    #expect(CardHarness.hasSealColour(loose), "without the box it lies over the foot")
    #expect(!CardHarness.hasSealColour(try #require(draw(Intruder.self, look))))
  }

  @Test func theBoxLeavesAShapeItsLineAndItsShadow() throws {
    let look = CardHarness.Look(scheme: .light, size: .large, full: false)
    let loose = try #require(draw(ShapedSample.self, look, isBounded: false, around: Space.page))
    let boxed = try #require(draw(ShapedSample.self, look, around: Space.page))
    #expect(boxed.dataProvider?.data == loose.dataProvider?.data)
  }

  @Test func aModuleOfNestedPartsLearnsItsBox() throws {
    NestedSample.seen = []
    let look = CardHarness.Look(scheme: .light, size: .accessibility2, full: false)
    _ = try #require(draw(NestedSample.self, look))
    let last = try #require(NestedSample.seen.last)
    #expect(last.width == CardHarness.width - 2 * Space.l)
    #expect(last.textSize == .accessibility2 && last.bot == "sage")
  }

  /// An older app meets a kind of a later version, such as a screen that a bot composed.
  @Test func anUnknownKindSaysWhatItIsInWords() throws {
    let catalog = Catalog([.card(NoticeSample.self)])
    func picture(_ fallback: String?) throws -> CGImage {
      let card = CardRecord(
        id: "crd_1", threadId: "thr_1", state: .open, createdBy: .engine, fallback: fallback,
        body: .unknown("view", .object(["viewId": .string("viw_1")])))
      #expect(catalog.load(card) == nil && catalog.actions(card, CardStatus()).isEmpty)
      return try #require(
        CardHarness.picture(
          CardFrame(
            card: card, status: CardStatus(), bot: BotFace(slug: "sage", name: "Sage"),
            stage: Stage(host: HarnessHost(), catalog: catalog)),
          CardHarness.Look(scheme: .light, size: .large, full: false)))
    }
    let long = String(repeating: "Four trips, the cheapest on Friday. ", count: 12)
    #expect(try picture(long).height > picture(nil).height)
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
    // From before a new pairing: only the owner can say whether it still counts, and only while the card is open.
    #expect(ids(CardStatus(outbox: .held, held: "op_1")) == ["send_again", "discard"])
    #expect(ids(CardStatus(state: .resolved, outbox: .held, held: "op_1")).isEmpty)
    #expect(
      Words.status(
        notice(state: .dismissed), CardStatus(state: .dismissed, outbox: .held), thisDevice: nil)
        == "Dismissed")
    let now = ActionEffect.now(Mutation(kind: .other, route: "POST /pause"))
    #expect(Words.disabled(now, CardStatus(link: .noInternet)) != nil)
    #expect(Words.disabled(now, CardStatus(link: .live)) == nil)
    #expect(Words.disabled(.answer(.init(action: "ack")), CardStatus(link: .noInternet)) == nil)
  }

  /// A draft that was approved may have gone, so the line under it says only that its time is over.
  @Test func anExpiredDraftDoesNotSayThatNothingWasSent() {
    var draft = notice(state: .expired)
    draft.body = .unknown("draft", .null)
    let status = CardStatus(state: .expired)
    #expect(Words.status(draft, status, thisDevice: nil) == "This draft expired.")
    #expect(
      Words.status(notice(state: .expired), status, thisDevice: nil)
        == "This request expired and nothing was done.")
  }

  /// The card does not say how the owner decided, and what was refused was not done.
  @Test func whatWasAskedIsAnsweredAndNeverDone() throws {
    let samples: [CardRecord.Body] = [
      .question(QuestionCard(prompt: "Shall I?", options: ["Yes", "No"], allowFreeText: false)),
      .signIn(SignInCard(accountId: "me@example.com", reason: "expired")),
      .grantRenewal(GrantRenewalCard(grants: [], dueAt: 0)),
    ]
    for body in samples {
      var card = notice(state: .resolved)
      card.body = body
      #expect(Words.done(card) == "Answered")
    }
    #expect(Words.done(notice(state: .resolved)) == "Done")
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
    // Every page is blank, and no row is.
    let blank = CardHarness.run(Blank.self, fixtures: [.init("blank", notice())])
    #expect(blank.count == 4 && blank.allSatisfy { $0.hasSuffix("detail): empty") }, "\(blank)")
  }

  /// A view that was read by an old number is the old one, so that no test passes for want of the newest.
  @Test func theHarnessGivesTheRevisionThatIsAskedFor() async throws {
    let host = HarnessHost()
    let id = "vw_01JZ0000000000000000000001"
    for rev in 1...2 { host.views[id] = KitView(id: id, rev: rev, title: "\(rev)", blocks: []) }
    let read = { (rev: Int?) in try await host.view(id, rev: rev, in: "thr_1").view.rev }
    #expect(try await read(nil) == 2)
    #expect(try await read(1) == 1)
    await #expect(throws: DaemonError.self) { try await read(3) }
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

  @Test func aHeldAnswerIsSentAgainOrDropped() async {
    await stage.perform(.sendAgain("op_1"), card: notice())
    await stage.perform(.discard("op_2"), card: notice())
    #expect(host.sentAgain == ["op_1"] && host.discarded == ["op_2"])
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
