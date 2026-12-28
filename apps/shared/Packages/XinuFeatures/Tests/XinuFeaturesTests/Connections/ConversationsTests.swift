import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The owner says for each conversation what bots may do there, and signs all of it at once.
@MainActor @Suite struct ConversationsTests {
  private typealias Choices = ConversationChoices

  private func place(_ choices: Choices?, _ id: String) throws -> Choices.Place {
    try #require(choices?.places.first { $0.id == id })
  }

  @Test func whatIsSignedStandsFirstAndNoRowMovesWhileItIsChanged() throws {
    let made = DemoConnections.conversation
    var choices = Choices([
      made("D1", "Mara", "dm", .read, false), made("C1", "#team", "public", .read, false),
      made("C2", "#Design", "private", .write, true), made("C3", "#pay", "private", .none, false),
      // Nothing can be said of these two, so nothing is offered.
      ConnectionChoice(id: "C4", title: "#old", kind: "public"),
      made("C5", "#new", "public", .unknown("listen"), false),
    ])
    #expect(choices.places.map(\.id) == ["C2", "C3", "C1", "D1"])
    #expect(choices.places(now: .write, named: "").map(\.id) == ["C2"])
    #expect(choices.places(now: .closed, named: "").map(\.id) == ["C3"])
    #expect(choices.places(now: .read, named: "").map(\.id) == ["C1", "D1"])
    #expect(choices.places(now: .read, named: " MAR ").map(\.id) == ["D1"])
    #expect(try place(choices, "C2").note == "Private · People of another company read it")
    #expect(try place(choices, "C1").note == nil)
    #expect(!choices.canGoOn)

    choices.choose(.closed, in: "C1")
    #expect(choices.places(now: .read, named: "").map(\.id) == ["C1", "D1"])
    choices.choose(.read, in: "C2")
    #expect(choices.canGoOn)
    #expect(choices.items.map(\.value) == [.null, .string("none")])
    #expect(
      choices.items.map(\.key) == ["C2", "C1"].map { "slack:acc_chat:conversation:\($0)" })
    // Whoever puts it back has changed nothing.
    choices.choose(.read, in: "C1")
    choices.choose(.write, in: "C2")
    #expect(!choices.canGoOn && choices.items.isEmpty)
  }

  @Test func noMoreGoesOnOneSheetThanCanBeSigned() {
    var choices = Choices(
      (1...21).map { DemoConnections.conversation("C\($0)", "#room-\($0)") })
    for n in 1...20 { choices.choose(.write, in: "C\(n)") }
    #expect(choices.canGoOn && !choices.isTooMuch)
    choices.choose(.write, in: "C21")
    #expect(!choices.canGoOn && choices.isTooMuch)
  }

  @Test func slackLoadsChoicesOnlyWhenConversationsOpens() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    let path = "/accounts?choices=\(DemoConnections.chat)"
    await flow.readChats()
    #expect(await scene.demo.daemon.seen.filter { $0.path == path }.isEmpty)
    await flow.lookAtConversations()
    #expect(await scene.demo.daemon.seen.filter { $0.path == path }.count == 1)
    #expect(flow.conversations?.places.count == 9)
  }

  @Test func whatIsChosenCountsOnceItIsSigned() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    #expect(flow.row?.hasConversations == true && flow.name == "Slack")
    await flow.lookAtConversations()
    #expect(flow.page == .conversations && flow.missing == nil)
    #expect(try place(flow.conversations, "C1").access == .read)
    flow.conversations?.choose(.closed, in: "C1")
    flow.conversations?.choose(.write, in: "D1")
    await flow.signConversations()
    #expect(flow.isDone)
    let now = { (id: String) in
      scene.demo.connections.turn { state in
        state.conversations[DemoConnections.chat]?.first { $0.id == id }?.access
      }
    }
    #expect(now("C1") == .read, "nothing counts before it is signed")

    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    let model = SigningModel(try #require(scene.stage.signing), workspace: scene.workspace) {}
    await model.load()
    scene.stage.endSigning()
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.isDone)
    #expect(now("C1") == ConnectionChoice.Access.none && now("D1") == .write)

    let again = scene.flow(.detail, id: DemoConnections.chat)
    await again.lookAtConversations()
    #expect(try place(again.conversations, "C1").given == .closed)
  }

  /// The page stays, so that one tap asks once more, and no sign-in begins of it.
  @Test func withoutAnAnswerThePageSaysSoAndAsksAgain() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    let path = "/accounts?choices=\(DemoConnections.chat)"
    await scene.demo.daemon.turn {
      $0.refusals[path] = ErrorBody(code: .providerError, message: "", retryable: true)
    }
    await flow.lookAtConversations()
    #expect(flow.page == .conversations && flow.conversations == nil && flow.missing != nil)
    await scene.demo.daemon.turn { $0.refusals[path] = nil }
    await flow.lookAtConversations()
    #expect(flow.missing == nil && flow.conversations?.places.count == 9)
  }
}
