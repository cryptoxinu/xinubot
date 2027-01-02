import Foundation
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What an open talk says and does when the Mac is paused, slow or away.
@MainActor @Suite struct OpenTalkTests {
  /// A pause is no trouble with the link, so the pages about the Mac stay as they are. An open talk has nothing else
  /// that says it.
  @Test func anOpenTalkSaysThatEverythingIsPaused() {
    #expect(LinkWords.banner(.paused)?.title == "Xinu Bot is paused")
    #expect(LinkWords(.paused) == nil)
    #expect(LinkWords.banner(.live) == nil)
    #expect(LinkWords.banner(.noInternet) != nil && LinkWords(.noInternet) != nil)
  }

  private func talk(_ bot: Slug, _ workspace: Workspace) async throws -> ThreadModel {
    for await content in workspace.store.observeRoster() {
      if let found = content.threads.first(where: { $0.thread.bot == bot }) {
        return ThreadModel(found.thread.id, workspace: workspace)
      }
    }
    throw CancellationError()
  }

  // MARK: Ask in a new thread

  /// The Mac takes a while to make it, and the owner goes on writing.
  @Test func whatIsWrittenAfterTheTapIsNotSent() async throws {
    let (demo, workspace) = try await open()
    let model = try await talk("post", workspace)
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("loaded") { model.content.thread != nil }
    let before = await demo.daemon.threads.count
    await demo.daemon.turn { $0.holds = "/threads" }
    let tap = Task { await model.askInNewThread() }
    try await eventually("it is asked for") {
      await demo.daemon.seen.contains { $0.method == "POST" && $0.path == "/threads" }
    }
    let second = Task { await model.askInNewThread() }
    model.composer.text = "Half a sent"
    await demo.daemon.letGo()
    let other = try #require(await tap.value)
    #expect(await second.value == nil, "one tap was on its way")
    #expect(model.composer.text == "Half a sent")
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(await demo.daemon.threads.count == before + 1)
    #expect(await !demo.daemon.messages.contains { $0.threadId == other })
  }

  @Test func whatCannotBeSentKeepsTheOwnerInTheTalk() async throws {
    let (_, workspace) = try await open()
    let model = try await talk("post", workspace)
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("loaded") { model.content.thread != nil }
    let long = String(repeating: "a", count: Workspace.largestMessage)
    model.composer.text = long
    #expect(await model.askInNewThread() == nil)
    #expect(model.composer.text == long)
    #expect(model.composer.problem == Words.tooLong(Workspace.largestMessage))
  }

  // MARK: Seen

  @Test func aCardThatTheMacDidNotHearOfIsToldAgain() async throws {
    let (demo, workspace) = try await open()
    let model = try await talk("poppy", workspace)
    let content = try await workspace.store.thread(model.id)
    let card = try #require(content.cards.first { $0.state == .open })
    func told() async -> Int {
      await demo.daemon.log.filter {
        if case .cardSeen(let seen) = $0.payload { seen.card.id == card.id } else { false }
      }.count
    }
    await demo.daemon.turn {
      $0.refusals["/cards"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    await model.saw(card)
    #expect(await told() == 0)
    await demo.daemon.turn { $0.refusals = [:] }
    await model.saw(card)
    await model.saw(card)
    #expect(await told() == 1)
  }

  // MARK: Undo without a connection

  private let undo = Mutation(
    kind: .other, route: "POST /rules/poppy/undo", body: ["version": .string("v7")])

  /// Tapped without a connection. Returns what the line shows once the Mac is back.
  private func undone(
    _ meanwhile: @escaping @Sendable (isolated FakeDaemon) -> Void = { _ in }
  ) async throws -> (demo: Demo, workspace: Workspace, stage: Stage, tap: QuietTap) {
    let (demo, workspace) = try await open()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let tap = QuietTap()
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !workspace.link.isLive }
    let work = Task { await tap.send(undo, on: stage) }
    try await eventually("it waits") { tap.phase == .waits }
    // The same line, drawn anew.
    let again = QuietTap()
    let look = Task { await again.look(for: undo, on: stage) }
    defer { look.cancel() }
    try await eventually("it still waits") { again.phase == .waits }
    await demo.daemon.turn(meanwhile)
    await demo.daemon.turn { $0.unreachable = nil }
    await work.value
    return (demo, workspace, stage, tap)
  }

  @Test func anUndoIsDoneWhenTheMacTookIt() async throws {
    let (demo, _, stage, tap) = try await undone()
    #expect(tap.phase == .done && stage.problem == nil)
    #expect(await demo.daemon.rulesUndone == ["v7"])
  }

  /// It was changed on another device in the meantime.
  @Test func anUndoThatTheMacRefusesIsNotCalledUndone() async throws {
    let (demo, workspace, stage, tap) = try await undone {
      $0.refusals["/rules"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    #expect(tap.phase == .ready)
    #expect(stage.problem == Words.refusal(.conflict))
    #expect(await demo.daemon.rulesUndone.isEmpty)
    #expect(try await workspace.store.outbox().isEmpty)
  }

  // MARK: An answer from before

  /// "Send again" stands under words that the owner can read, and these are what goes.
  @Test(arguments: ["option", "text"])
  func aHeldAnswerShowsWhatItSends(_ name: String) async throws {
    let (_, workspace) = try await open()
    let model = try await talk("poppy", workspace)
    let content = try await workspace.store.thread(model.id)
    let card = try #require(content.cards.first { $0.kind == "question" })
    let words = "On the *second* day\u{200B}"
    try await workspace.store.enqueue(
      Mutation(
        kind: .answer, route: "POST /cards/\(card.id)/answer",
        body: ["answer": .object([name: .string(words)])], threadId: model.id, cardId: card.id),
      id: UUID(), at: Date().millis)
    let item = try #require(try await workspace.store.outbox().last).id
    #expect(
      Timeline.status(
        of: card, try await workspace.store.thread(model.id), link: .live, canApprove: true,
        now: Date()
      ).heldWords == nil, "it is on its way")
    try await workspace.store.settle(item, .held)
    let status = Timeline.status(
      of: card, try await workspace.store.thread(model.id), link: .live, canApprove: true,
      now: Date())
    #expect(status.heldWords == words)
    let catalog = Catalog(registrations)
    let actions = catalog.actions(card, status)
    #expect(actions.map(\.id) == ["send_again", "discard"])
    guard case .sendAgain(let sent)? = actions.first?.effect else {
      Issue.record("The reviewed answer must be available to send again")
      return
    }
    #expect(sent == item)
    #expect(actions.map { String(localized: $0.title) } == ["Send again", "Discard answer"])
    #if os(macOS)
      let stage = Stage(host: workspace, catalog: catalog)
      let frame = CardFrame(card: card, status: status, bot: Self.poppy, stage: stage)
      let heard = Heard(frame)
      let review = try #require(heard.words.firstIndex { $0.contains("*second*") })
      #expect(heard.words.contains { $0.contains("[zero-width space]") })
      let send = try #require(heard.words.firstIndex { $0.contains("Send again") })
      #expect(review < send)
      let covered = Heard(frame.redacted(reason: .privacy))
      #expect(!covered.words.contains { $0.contains("Send again") })
      let inbox = Heard(CardActs(card, status: status, stage: stage) { _ in })
      #expect(inbox.words.contains { $0.contains("Review answer") })
      #expect(!inbox.words.contains { $0.contains("second") || $0.contains("Send again") })
    #endif
  }

  @Test func aHeldAnswerCannotReplaceWhatTheMacHasHiddenOrAnswered() {
    let samples = Samples()
    let catalog = Catalog(registrations)
    let held = CardStatus(outbox: .held, held: "one", heldWords: "Earlier words")
    let hidden = QuestionCard(
      prompt: "Which train?", allowFreeText: true,
      answerRanges: [TextRange(start: 0, end: 7, kind: .vault)])
    let answered = QuestionCard(prompt: "Which train?", allowFreeText: true, answer: "Neither")
    for question in [hidden, answered] {
      let card = samples.card(.question(question))
      #expect(Words.heldAnswer(card, held) == nil)
      #expect(catalog.actions(card, held).map(\.id) == ["discard"])
    }
    let blank = CardStatus(outbox: .held, held: "one", heldWords: " \n ")
    let card = samples.card(Samples.question)
    #expect(catalog.actions(card, blank).map(\.id) == ["discard"])
    let closed = CardStatus(state: .resolved, outbox: .held, held: "one", heldWords: "Earlier")
    #expect(Words.heldAnswer(card, closed) == nil)
    #expect(catalog.actions(card, closed).isEmpty)
  }

  private static let poppy = BotFace(
    slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)

  // MARK: What is read aloud

  #if os(macOS)
    @Test func aNoteOfAnotherBotSaysThatItIsOne() async throws {
      let (_, workspace) = try await open(.empty)
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      let note = MessageRecord(
        id: "msg_01JZ0000000000000000000001", threadId: "thr_01JZ0000000000000000000001",
        role: .peer, source: .bot, blocks: [.text(TextBlock(text: "The table is booked"))],
        origin: .agent, createdAt: 0)
      let heard = Heard(
        MessageView(message: note, bot: Self.poppy, stage: stage) { _ in })
      let said = heard.words.filter { $0.contains("From another bot") }
      #expect(said.count == 1, "\(heard.words)")
      let first = try #require(heard.words.firstIndex { $0.contains("From another bot") })
      let words = try #require(heard.words.firstIndex { $0.contains("The table is booked") })
      #expect(first <= words)
    }
  #endif
}
