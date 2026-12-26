import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// An approval between the devices of the owner: one that cannot sign, one that was first, and a click that nobody
/// meant (L35, rules 21 to 24).
@MainActor @Suite struct HandOverTests {
  private func sheet(
    _ trouble: Demo.Trouble = []
  ) async throws -> (demo: Demo, workspace: Workspace, model: SigningModel) {
    let demo = try await Demo(.empty, trouble: trouble, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    let card = Samples().card(Samples().approval())
    await demo.daemon.add(card: card)
    await demo.daemon.run(Samples.run, .needsOwner, needs: .approval, in: card.threadId)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = SigningModel(
      SigningItem(request: .decision(try verify(card), .once), card: card), workspace: workspace
    ) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    return (demo, workspace, model)
  }

  private final class Time { var now = ContinuousClock.now }

  private func count(_ end: String, _ demo: Demo) async -> Int {
    await demo.daemon.seen.count { $0.path.hasSuffix(end) }
  }

  @Test func aDeviceWithoutAKeyNamesThoseThatCanSign() async throws {
    let (demo, workspace, model) = try await sheet(.otherFace)
    await demo.daemon.enrol(other: "dev_reader", name: "Shelf iPad")
    await demo.daemon.set {
      $0.cannotApprove = ["dev_reader"]
      $0.silent = []
    }
    #expect(model.handsOver && !model.canSign && model.approval != nil)
    let handOver = try #require(model.handOver)
    #expect(!handOver.canSend, "nobody knows yet to whom")
    await handOver.load()
    #expect(handOver.devices?.map(\.name) == ["Garden iPhone"])
    let phone = try #require(handOver.devices?.first)
    #expect(handOver.line(phone) == "Can approve")
    await handOver.send()
    #expect(handOver.problem == nil && handOver.line(phone).hasPrefix("Notice went at "))
    // Within half a minute no other one goes, also from a sheet that is opened anew.
    await handOver.send()
    let again = HandOver(handOver.card, workspace: workspace)
    await again.load()
    #expect(again.isResting && !again.canSend)
    try await workspace.notify(card: handOver.card)
    #expect(await count("/notify", demo) == 1)
    // It still says no, and no password or finger was asked for.
    await model.deny()
    try await eventually("denied") { await count("/decision", demo) == 1 }
    #expect(demo.vault.state.withLock { $0.prompts }.isEmpty)
  }

  /// The key is good, so nobody is asked to pair again.
  @Test func aClosedLidIsSaidInPlaceOfALostKey() async throws {
    let (demo, workspace, model) = try await sheet(.closedLid)
    #expect(workspace.approving == .resting && model.handsOver)
    let handOver = try #require(model.handOver)
    #expect(handOver.why == Approving.resting.line)
    await handOver.load()
    #expect(handOver.devices?.map(\.name) == ["Garden iPhone"])
    demo.vault.state.withLock { $0.isResting = false }
    // As the page of this device does when it opens.
    await workspace.lookForHost()
    #expect(!model.handsOver && workspace.canApprove)
  }

  /// What it signed would count for nothing, so it signs nothing and says where the owner answers.
  @Test func aDeviceInQuestionSaysWhereTheOwnerAnswers() async throws {
    let (demo, workspace, model) = try await sheet(.inQuestion)
    try await eventually("heard") { workspace.approving == .inQuestion(Demo.sayFirst) }
    #expect(!workspace.canApprove && model.handsOver && !model.canSign)
    let handOver = try #require(model.handOver)
    #expect(handOver.why == workspace.approving.line)
    #expect(String(localized: handOver.why).hasPrefix("\(Demo.sayFirst). Until then"))
    #expect(workspace.approving.isUrgent && !workspace.approving.canPairAgain)
    await handOver.load()
    #expect(handOver.devices?.map(\.name) == ["Garden iPhone"])
    // The owner says it there, and nothing has to be opened anew.
    await demo.daemon.set { $0.sayFirst = nil }
    await demo.daemon.enrol(other: "dev_next", name: "Shelf iPad")
    try await eventually("settled") { workspace.approving == .yes }
    #expect(!model.handsOver && workspace.canApprove)
  }

  /// Hidden letters in what a daemon says are not drawn as if they were words of the app.
  @Test func hiddenLettersOfTheDaemonAreNotRepeated() {
    let line = String(localized: Approving.inQuestion("Say it\u{202E} here").line)
    #expect(line.hasPrefix("Say it on another device. Until then"))
  }

  /// Who could pair again is told so, and who approves nothing by its nature is not sent there.
  @Test func eachReasonHasItsOwnWords() {
    let all: [Approving] = [
      .yes, .changed, .resting, .hostHere, .noSensor, .noKey, .inQuestion(Demo.sayFirst),
    ]
    for one in all {
      let words = [one.short, one.hint, one.line].compactMap(\.self).map { String(localized: $0) }
      #expect(words.contains { $0.contains("air") && $0.contains("again") } == one.canPairAgain)
      #expect((one.hint == nil) == (one == .yes))
    }
    #expect(Set(all.map { String(localized: $0.line) }).count == all.count)
  }

  @Test func aDeviceThatNoNoticeReachesIsNamedAsOne() async throws {
    let (demo, _, model) = try await sheet(.otherFace)
    await demo.daemon.set { $0.silent = [Demo.otherPhone] }
    let handOver = try #require(model.handOver)
    await handOver.load()
    await handOver.send()
    #expect(handOver.line(try #require(handOver.devices?.first)) == "No notice went there")
  }

  @Test func withAKeyNothingIsHandedOver() async throws {
    let (_, _, model) = try await sheet()
    #expect(!model.handsOver && model.canSign)
  }

  /// Another program can bring the sheet under the pointer, or itself over it.
  @Test func aClickCountsOnlyOnASheetThatWasInFront() async throws {
    let (demo, _, model) = try await sheet()
    let time = Time()
    model.uptime = { time.now }
    model.isInFront(false)
    await model.sign()
    await model.never()
    model.isInFront(true)
    time.now += .milliseconds(499)
    await model.sign()
    await model.never()
    #expect(demo.vault.state.withLock { $0.prompts }.isEmpty && !model.isDone)
    // What is new on it has to be there as long.
    model.choice = .always
    model.end(of: model.reading, isVisible: true)
    time.now += .milliseconds(499)
    await model.sign()
    #expect(demo.vault.state.withLock { $0.prompts }.isEmpty)
    time.now += .milliseconds(1)
    await model.sign()
    #expect(demo.vault.state.withLock { $0.prompts.count } == 1 && model.isDone)
  }

  /// The first answer wins, and the sheet that is still open says whose it was.
  @Test(arguments: [true, false]) func theSheetSaysWhoWasFirst(hasLeft: Bool) async throws {
    let (demo, workspace, model) = try await sheet(.otherFace)
    let running = Task { await model.run() }
    let id = try #require(model.item.card?.id)
    let at = Date().millis
    if hasLeft {
      await demo.daemon.turn {
        $0.append(
          .actionState(ActionStateChanged(actionId: Self.action, state: .dispatched)), in: nil)
      }
    }
    await demo.daemon.update(id) {
      ($0.state, $0.resolvedBy, $0.resolvedAt) = (.resolved, Demo.otherPhone, at)
    }
    let words =
      "This was answered on “Garden iPhone” \(Words.at(Date(millis: at), now: workspace.now()))."
    try await eventually("it says who and when") {
      if case .refused(let why) = model.content { why == words } else { false }
    }
    let watching = Task { await model.watchAnswer() }
    defer {
      running.cancel()
      watching.cancel()
    }
    if hasLeft {
      try await Task.sleep(for: .milliseconds(100))
      #expect(!model.canStop, "it is on its way, and a stop would take nothing back")
      return
    }
    try await eventually("it can be stopped") { model.canStop }
    await model.stopRun()
    try await eventually("the run is stopped") { await count("/cancel", demo) == 1 }
  }

  private nonisolated static let action = "act_01JZ0000000000000000000001"

  /// The owner said no on this device after another one had said yes.
  @Test func aNoThatCameTooLateOffersToStop() {
    let catalog = Catalog(registrations)
    var card = Samples().card(Samples().approval(), state: .resolved)
    card.runId = Samples.run
    func offered(_ saidNo: Bool, _ action: ActionState?) -> [String] {
      catalog.actions(
        card,
        CardStatus(
          state: .resolved, outbox: .refused, action: action, refusal: .conflict, saidNo: saidNo)
      ).map(\.id)
    }
    #expect(offered(true, nil) == ["stop_run"] && offered(true, .approved) == ["stop_run"])
    #expect(offered(false, nil).isEmpty)
    for gone in [ActionState.dispatched, .confirmed, .refused] {
      #expect(offered(true, gone).isEmpty)
    }
  }

  /// Without a key the card still opens its sheet. What only a key can do stays grey.
  @Test func aCardOpensItsSheetWithoutAKey() throws {
    let status = CardStatus(canApprove: false)
    let approval = Samples().card(Samples().approval())
    let review = try #require(Catalog(registrations).actions(approval, status).first)
    #expect(String(localized: review.title) == "Review")
    #expect(Words.disabled(review.effect, status) == nil)
    let renewal = Samples().card(Samples().renewal())
    let renew = try #require(Catalog(registrations).actions(renewal, status).first)
    #expect(Words.disabled(renew.effect, status) != nil)
  }

  /// One line in the window of the system: what is done and to whom, with every hidden letter to be seen.
  @Test func theLineOfTheSystemNamesTheTarget() {
    func prompt(_ to: String) -> String {
      ActionWords.prompt(Samples().action(target: ["to": .array([.string(to)])]))
    }
    #expect(prompt("ana@example.com") == "Send a mail: ana@example.com")
    let long = prompt("\(String(repeating: "a", count: 200))@bank.example")
    #expect(long.count == 80 && long.hasSuffix("@bank.example") && long.contains("…"))
    #expect(prompt("ana\u{202E}@example.com").contains("[") && !prompt("a\nb").contains("\n"))
  }
}
