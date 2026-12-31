import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore
import XinuVerify

@testable import XinuFeatures
@testable import XinuSync

/// An act that went out by the owner's own order says so, and leads to that message (CHANGES 1404).
@MainActor @Suite struct OrderedTests {
  private func message(
    _ id: MessageId, _ role: MessageRecord.Role, at: Millis
  ) -> MessageRecord {
    MessageRecord(
      id: id, threadId: "t", role: role, source: role == .owner ? .owner : .bot,
      blocks: [.text(TextBlock(text: id))], origin: .agent, createdAt: at)
  }

  private func order(
    _ action: ActionId, at: Millis, by message: MessageRecord?
  ) -> OwnersOrder {
    OwnersOrder(action: action, at: at, text: "You ordered this", message: message, back: 1)
  }

  private func talk() async throws -> (demo: Demo, id: ThreadId, model: ThreadModel) {
    let (demo, workspace) = try await open()
    let threads = await demo.daemon.threads
    let id = try #require(threads.first { $0.bot == "poppy" }).id
    // Finish the demo approval so only work started by the test can defer the order line.
    await demo.daemon.run(Samples.run, .succeeded, in: id)
    return (demo, id, ThreadModel(id, workspace: workspace))
  }

  private func done(by message: MessageId) -> EventFrame.Payload {
    let by = OrderedBy(messageId: message, text: "You ordered this")
    return .actionState(ActionStateChanged(actionId: "act_1", state: .confirmed, ordered: by))
  }

  private func says(_ model: ThreadModel) -> Bool {
    model.items.contains { if case .ordered = $0.row { true } else { false } }
  }

  private func ids(_ content: ThreadContent) -> [String] {
    Timeline.rows(content).map(\.id).filter { !$0.hasPrefix("at ") }
  }

  @Test func theLineStandsUnderTheAnswerThatTellsOfTheAct() {
    var content = ThreadContent()
    let asked = message("m1", .owner, at: 10)
    content.messages = [asked, message("m2", .bot, at: 20), message("m3", .bot, at: 40)]
    content.orders = [order("act_1", at: 30, by: asked)]
    #expect(ids(content) == ["m1", "m2", "m3", "ordered act_1"])
    // What was said later is about something else.
    content.messages = [asked, message("m4", .owner, at: 40), message("m5", .bot, at: 50)]
    #expect(ids(content) == ["m1", "ordered act_1", "m4", "m5"])
  }

  @Test func itWaitsForTheAnswerWhileTheWorkGoesOn() async throws {
    let (demo, id, model) = try await talk()
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    await demo.daemon.append(
      .runState(RunStateChanged(runId: "run_1", state: .running)), in: id)
    await demo.daemon.append(done(by: "msg_gone"), in: id)
    try await eventually("it is known") { !model.content.orders.isEmpty }
    #expect(model.content.run?.isActive == true && !says(model))
    await demo.daemon.append(
      .runState(RunStateChanged(runId: "run_1", state: .succeeded)), in: id)
    try await eventually("it says so") { says(model) }
    #expect(model.content.orders.first?.message == nil)
  }

  @Test func severalActsOfOneOrderSayItOnce() {
    var content = ThreadContent()
    let asked = message("m1", .owner, at: 10)
    content.messages = [asked, message("m2", .bot, at: 40)]
    content.orders = [order("act_1", at: 20, by: asked), order("act_2", at: 30, by: asked)]
    #expect(ids(content) == ["m1", "m2", "ordered act_1"])
  }

  @Test func anActFurtherUpThanThePageSaysNothingHere() {
    var content = ThreadContent()
    content.messages = [message("m2", .bot, at: 20)]
    content.orders = [order("act_1", at: 10, by: nil)]
    #expect(ids(content) == ["m2"])
  }

  /// From the event of the daemon to the message that the tap goes to.
  @Test func aTapGoesToTheMessageThatOrderedIt() async throws {
    let (demo, id, model) = try await talk()
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    let asked = try #require(model.content.messages.last { $0.role == .owner })
    await demo.daemon.append(done(by: asked.id), in: id)
    try await eventually("it says so") { says(model) }
    let order = try #require(model.content.orders.first)
    #expect(order.message?.id == asked.id)
    model.seek(order)
    let row = try #require(model.sought).row
    #expect(model.items.contains { $0.id == row })
    model.endSeeking()
    #expect(model.sought == nil)
    model.seek(OwnersOrder(action: "act_2", at: 1, text: "", message: nil, back: 0))
    #expect(model.sought == nil, "a message that is gone leads nowhere")
  }

  @Test func aTapReachesAnOrderSeveralPagesBack() async throws {
    let (demo, id, model) = try await talk()
    let start = Date(timeIntervalSinceNow: -180)
    let asked = MessageRecord(
      id: await demo.daemon.id("msg", at: start), threadId: id, role: .owner, source: .owner,
      blocks: [.text(TextBlock(text: "First"))], clientOpId: UUID().uuidString.lowercased(),
      origin: .owner, createdAt: start.millis)
    await demo.daemon.turn { daemon in
      daemon.add(message: asked)
      for index in 1...120 {
        let date = start + Double(index)
        daemon.add(
          message: MessageRecord(
            id: daemon.id("msg", at: date), threadId: id, role: .bot, source: .bot,
            blocks: [.text(TextBlock(text: "Answer"))], origin: .agent, createdAt: date.millis))
      }
    }
    await demo.daemon.append(done(by: asked.id), in: id)
    // A page keeps its beginning while more is said below it, so this one is opened when all of it is here.
    try await eventually("all of it is on this device") {
      (try? await model.workspace.store.messagesBack(to: asked.id, in: id)) == 121
    }
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("the order is shown") { says(model) }
    let order = try #require(model.content.orders.first { $0.message?.id == asked.id })
    #expect(!model.stored.contains(asked.id))
    model.seek(order)
    try await eventually("the jump is ready") { model.sought != nil }
    let hit = try #require(model.sought)
    #expect(hit.row == asked.clientOpId)
    #expect(hit.back == 121)
    #expect(model.items.contains { $0.id == hit.row })
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func howTheLineLooks(size: DynamicTypeSize) {
    let asked = message("m1", .owner, at: 10)
    let page = VStack(alignment: .leading, spacing: Space.m) {
      BotWords(text: "“Oat milk” is on the shared list.")
      OrderedLine(order: order("act_1", at: 20, by: asked), isOwners: false) {}
      BotWords(text: "Dinner with Mara is in the calendar.")
      OrderedLine(order: order("act_2", at: 30, by: nil), isOwners: false) {}
    }
    let problems = LookPicture.check(
      page.padding(Space.l), "ordered-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
