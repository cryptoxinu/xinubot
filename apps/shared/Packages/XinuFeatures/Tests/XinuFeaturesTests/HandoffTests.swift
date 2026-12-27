import Foundation
import Testing
import XinuDemo
import XinuPlatform
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A text that is open in Messages on one device of the owner, as both of them show it (L35, rule 45).
@MainActor @Suite struct HandoffTests {
  @Test func aSettledCopySaysWhatTheOwnerReported() throws {
    var handoff = Handoff(id: "hnd_1", deviceId: "dev_1", state: .unknown("unknown"), at: 1)
    let body = Samples.textMessage(state: .expired, handoff: handoff)
    var draft = try DraftModule.model(Samples().card(body)).draft
    draft.settles = Settles(handoffId: handoff.id)
    let waiting = try #require(AfterSend(draft, CardStatus()))
    #expect(waiting.actions.map(\.id) == ["reported_sent", "not_sent"])

    // Older resolved cards have no record of which answer was given.
    let status = CardStatus(state: .resolved, draft: .open)
    let answers: [(HandoffState, String)] = [
      (.unknown("unknown"), "Closed"),
      (.reported, "You said you sent this message"),
      (.notSent, "You said you didn’t send this message"),
    ]
    for (state, title) in answers {
      handoff.state = state
      draft.handoff = handoff
      let result = try #require(AfterSend(draft, status))
      #expect(result.title(at: status.now) == title)
      #expect(result.line(thisDevice: "dev_2") == nil)
      #expect(result.actions.isEmpty)
    }
    draft.settles = Settles(handoffId: "hnd_2")
    #expect(AfterSend(draft, status)?.title(at: status.now) == "Closed")
  }

  /// What one device shows of the card, and what a tap on it does.
  @MainActor private final class Screen {
    let demo: Demo
    let stage: Stage
    private let model: ThreadModel
    private let id: CardId
    private var following: Task<Void, Never>?

    init(_ demo: Demo, _ card: CardRecord) async throws {
      await demo.client.start()
      guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
      try await eventually("the link is live") { workspace.link.isLive }
      (self.demo, id) = (demo, card.id)
      let catalog = Catalog(registrations)
      stage = Stage(host: workspace, catalog: catalog)
      model = ThreadModel(card.threadId, workspace: workspace, catalog: catalog)
      following = Task { [model] in await model.follow() }
    }

    func end() { following?.cancel() }

    var card: CardRecord? { model.content.cards.first { $0.id == id } }
    var composed: [ComposeRequest] { demo.links.composed.withLock { $0 } }

    private var all: [CardAction] {
      guard let card else { return [] }
      return stage.catalog.actions(card, model.status(of: card, now: Date()))
    }
    var actions: [String] { all.map(\.id) }

    func action(_ name: String) throws -> CardAction {
      try #require(all.first { $0.id == name }, "\(name) is not among \(actions)")
    }

    func tap(_ action: CardAction) async throws {
      await stage.perform(action.effect, card: try #require(card))
      await stage.composing?.value
    }
  }

  /// First on the Mac and then on the phone, and the other way round.
  @Test(arguments: [false, true]) func aTextIsOpenOnOneDeviceOnly(phoneFirst: Bool) async throws {
    let mac = try await Demo(.talks, biometry: .touchID, pace: .milliseconds(1))
    let phone = try await Demo(.talks, beside: mac)
    let daemon = mac.daemon
    var samples = Samples()
    samples.thread = try #require(await daemon.threads.first).id
    let card = samples.card(Samples.textMessage(), id: await daemon.id("crd"))
    await daemon.add(card: card)
    let one = try await Screen(phoneFirst ? phone : mac, card)
    let other = try await Screen(phoneFirst ? mac : phone, card)
    defer { for screen in [one, other] { screen.end() } }
    for screen in [one, other] {
      try await eventually("it can be opened") { screen.actions.contains("handoff") }
    }
    let late = try other.action("handoff")
    try await one.tap(one.action("handoff"))
    #expect(
      one.composed == [
        ComposeRequest(
          participants: ["+12125550112"], text: "Running ten minutes late, sorry.")
      ])
    #expect(one.stage.problem == nil)

    // Both ask only how it ended, and a tap that came too late opens nothing.
    for screen in [one, other] {
      try await eventually("it is open") { screen.actions == ["reported_sent", "not_sent"] }
    }
    try await other.tap(late)
    #expect(other.composed.isEmpty)
    #expect(other.stage.problem?.hasPrefix("This text is already open on") == true)

    // The other device says that it did not go. Then it opens there, and the end of the first try counts for nothing.
    let old = try one.action("reported_sent")
    try await other.tap(other.action("not_sent"))
    for screen in [one, other] {
      try await eventually("it can be opened again") { screen.actions.contains("handoff") }
    }
    try await other.tap(other.action("handoff"))
    #expect(other.composed.count == 1 && one.composed.count == 1)
    try await eventually("it is open there") {
      one.actions == ["reported_sent", "not_sent"]
    }
    let before = await answers(daemon)
    try await one.tap(old)
    try await eventually("the old answer came") { await answers(daemon) > before }
    #expect(await daemon.cards.last?.state == .open)
    #expect(other.actions == ["reported_sent", "not_sent"])

    try await other.tap(other.action("reported_sent"))
    for screen in [one, other] {
      try await eventually("it is over") { screen.card?.state == .resolved }
      #expect(!screen.actions.contains("handoff"))
    }
  }

  private func answers(_ daemon: FakeDaemon) async -> Int {
    await daemon.seen.count { $0.path.hasSuffix("/answer") }
  }
}
