import Foundation
import Testing
import XinuCards
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

@MainActor
func eventually(
  _ what: Comment, _ location: SourceLocation = #_sourceLocation,
  _ holds: () async throws -> Bool
) async throws {
  for _ in 0..<1500 {
    if try await holds() { return }
    try await Task.sleep(for: .milliseconds(5))
  }
  Issue.record(what, sourceLocation: location)
}

/// The whole app without its window, open and live.
@MainActor
func open(_ scenario: Demo.Scenario = .talks) async throws -> (demo: Demo, workspace: Workspace) {
  let demo = try await Demo(scenario, pace: .milliseconds(1))
  await demo.client.start()
  guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
  try await eventually("the link is live") { workspace.link.isLive }
  return (demo, workspace)
}

@Suite struct CompositionTests {
  private func change(_ text: String, _ range: NSRange, _ new: String, pasted: Bool = false)
    -> TextChange
  {
    TextChange(range: range, replacement: new, isPasted: pasted)
  }

  @Test func pastedWordsAreMarkedAndMoveAlong() {
    var ranges = Composition.apply(
      change("", NSRange(location: 0, length: 0), "from a mail", pasted: true), to: [])
    #expect(ranges == [TextSpan(start: 0, end: 11, kind: .pasted)])
    ranges = Composition.apply(change("", NSRange(location: 0, length: 0), "See: "), to: ranges)
    #expect(ranges == [TextSpan(start: 5, end: 16, kind: .pasted)])
    // Typing inside splits it: what is typed is the owner's own.
    ranges = Composition.apply(change("", NSRange(location: 9, length: 0), "XX"), to: ranges)
    #expect(
      ranges == [
        TextSpan(start: 5, end: 9, kind: .pasted), TextSpan(start: 11, end: 18, kind: .pasted),
      ])
    ranges = Composition.apply(change("", NSRange(location: 0, length: 18), ""), to: ranges)
    #expect(ranges.isEmpty)
  }

  @Test func spacesAroundTheTextAreNotSent() {
    let (text, ranges) = Composition.trimmed(
      "  hello  ", [TextSpan(start: 0, end: 4, kind: .pasted)])
    #expect(text == "hello")
    #expect(ranges == [TextSpan(start: 0, end: 2, kind: .pasted)])
  }
}

@MainActor @Suite struct ThreadTests {
  private func running(_ model: ThreadModel) -> Task<Void, Never> { Task { await model.follow() } }

  @Test func aMessageStaysOneRowFromTapToStore() async throws {
    let (_, workspace) = try await open()
    let thread = try #require(try await first("sage", workspace))
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    let before = model.rows.count
    model.text = "Thank you"
    await model.send()
    #expect(model.text.isEmpty)
    var ids: Set<String> = []
    try await eventually("the answer is there") {
      for row in model.rows.dropFirst(before) {
        switch row {
        case .waiting(let item): ids.insert(item.id)
        case .message(let message, _) where message.role == .owner: ids.insert(row.id)
        default: break
        }
      }
      return model.content.messages.contains {
        $0.role == .bot && $0.blocks.contains(.text(TextBlock(text: "Noted: Thank you")))
      }
    }
    #expect(ids.count == 1)
    #expect(model.rows.count { if case .waiting = $0 { true } else { false } } == 0)
  }

  @Test func textTypedAfterSendStays() async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("sage", workspace))
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    model.text = "First"
    await model.send()
    model.text = "Second"
    try await eventually("sent") {
      await demo.daemon.messages.contains { $0.role == .owner && $0.deviceId != nil }
    }
    try await eventually("kept on the other side") {
      await demo.daemon.state["unsent:\(thread)"]?.value != .null
    }
    #expect(model.text == "Second")
  }

  @Test func aLongRunOffersAnotherThread() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("quill", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let task = running(model)
    defer { task.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    #expect(!model.offersNewThread(at: Date(timeIntervalSinceNow: 50)))
    #expect(model.offersNewThread(at: Date(timeIntervalSinceNow: 70)))
    model.text = "something else"
    let other = try #require(await model.askInNewThread())
    #expect(other != id)
    #expect(model.text.isEmpty)
    try await eventually("the words go there") {
      await demo.daemon.messages.contains { $0.threadId == other && $0.role == .owner }
    }
  }

  @Test func aFileThatIsTooLargeUploadsNothing() async throws {
    let (demo, workspace) = try await open()
    let model = ThreadModel(
      try #require(try await first("sage", workspace)), workspace: workspace)
    let before = await demo.daemon.uploads
    await model.attach(
      Data(count: 51 * 1024 * 1024), name: "film.mov", mediaType: "video/quicktime")
    #expect(model.attachments.isEmpty)
    #expect(model.problem?.contains("50 MB") == true)
    #expect(await demo.daemon.uploads == before)
  }

  /// The message waits for its files, and the button does not turn into Stop meanwhile.
  @Test func aFileOfAnotherAppIsReadBesideTheScreen() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("quill", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).txt")
    try Data("notes".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.canStop }
    model.text = "with it"
    let reading = Task { await model.attach(contentsOf: file, mediaType: "text/plain") }
    try await eventually("reads or has read") { !model.canSend || !model.attachments.isEmpty }
    if model.attachments.isEmpty { #expect(!model.canStop) }
    await reading.value
    #expect(model.canSend && model.attachments.map(\.name) == [file.lastPathComponent])
    await model.attach(contentsOf: file.appending(path: "missing"), mediaType: "text/plain")
    #expect(model.problem == "This file cannot be read." && model.attachments.count == 1)
  }

  // MARK: What was typed before

  private func typed(_ text: String) -> UnsentText {
    UnsentText(text: text, ranges: [], attachments: [])
  }

  /// Typed without a connection, and the app was started again.
  @Test func whatWasTypedOfflineComesBack() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("sage", workspace))
    try await workspace.store.type(typed("not sent yet"), in: id)
    #expect(try await workspace.store.composer(id).dirty)
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("it is there") { model.text == "not sent yet" }
  }

  @Test func aKeyBeforeTheStoredTextTakesNothingAway() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("sage", workspace))
    try await workspace.store.type(typed("from before"), in: id)
    let model = ThreadModel(id, workspace: workspace)
    model.text = "new"
    model.edited(
      TextChange(range: NSRange(location: 0, length: 0), replacement: "new", isPasted: true))
    #expect(try await workspace.store.composer(id).text.text == "from before")
    await model.send()
    #expect(try await workspace.store.outbox().isEmpty, "the owner did not see both yet")
    #expect(model.text == "from before\nnew")
    #expect(model.ranges == [TextSpan(start: 12, end: 15, kind: .pasted)])
    try await eventually("both are stored") {
      try await workspace.store.composer(id).text.text == "from before\nnew"
    }
  }

  // MARK: History

  /// Nothing else happens in the thread, so only the pull itself can bring the older page.
  @Test func olderMessagesComeInAQuietThread() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("sage", workspace))
    let old = Date().millis
    await demo.daemon.turn { daemon in
      for n in 0..<150 {
        daemon.add(
          message: MessageRecord(
            id: daemon.id("msg"), threadId: id, role: .bot, source: .bot,
            blocks: [.text(TextBlock(text: "old \(n)"))], origin: .agent, createdAt: old))
      }
    }
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("the last page") {
      model.content.messages.count == 60
        && model.content.messages.last?.blocks == [.text(TextBlock(text: "old 149"))]
    }
    await model.loadOlder()
    try await eventually("one more") { model.content.messages.count == 120 }
    await model.loadOlder()
    try await eventually("all") { model.content.messages.count > 150 && !model.content.more }
  }

  // MARK: What an event says about a message

  private struct KeptLine: MessageLineKind {
    static let event = "sample.kept"
    static func line(_ payload: JSONObject) -> MessageLine? { MessageLine("Noted") }
  }

  @Test func theLineOfAnEventStandsBelowItsMessage() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("sage", workspace))
    let model = ThreadModel(id, workspace: workspace, catalog: Catalog([.line(KeptLine.self)]))
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    let message = try #require(model.content.messages.first { $0.role == .owner }).id
    await demo.daemon.append(
      .unknown("sample.kept", .object(["messageId": .string(message)])), in: id)
    try await eventually("it is there") {
      model.rows.contains(.line(message, 0, MessageLine("Noted")))
    }
    let place = try #require(model.rows.firstIndex(of: .line(message, 0, MessageLine("Noted"))))
    guard case .message(let above, _) = model.rows[place - 1] else {
      Issue.record("it stands somewhere else")
      return
    }
    #expect(above.id == message)
  }

  // MARK: What got nowhere

  @Test func aStopThatFailedCanBeTappedAgain() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("quill", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    await demo.daemon.turn {
      $0.refusals["/runs"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    await model.stop()
    try await eventually("refused") { model.content.outbox.contains { $0.state == .refused } }
    #expect(!model.isStopping && model.canStop)
    await demo.daemon.turn { $0.refusals = [:] }
    await model.stop()
    try await eventually("stopped") { !model.canStop }
  }

  @Test func aHeldAnswerNamesItsItem() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("sage", workspace))
    let content = try await workspace.store.thread(id)
    let card = try #require(content.cards.first { $0.kind == "question" })
    try await workspace.store.enqueue(
      Mutation(
        kind: .answer, route: "POST /cards/\(card.id)/answer", threadId: id, cardId: card.id),
      id: UUID(), at: Date().millis)
    let item = try #require(try await workspace.store.outbox().last).id
    try await workspace.store.settle(item, .held)
    let status = Timeline.status(
      of: card, try await workspace.store.thread(id), link: .live, canApprove: true, now: Date())
    #expect(status.held == item)
    #expect(
      Catalog(registrations).actions(card, status).map(\.id) == ["send_again", "discard"])
  }

  @Test func aMessageThatIsTooLongStaysInTheField() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("sage", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let long = String(repeating: "a", count: Workspace.largestMessage)
    model.text = long
    await model.send()
    #expect(model.text == long)
    #expect(model.problem == Words.tooLong(Workspace.largestMessage))
    #expect(model.problem?.contains("1 MB") == true)
    #expect(try await workspace.store.outbox().isEmpty)
  }

  @Test func theRosterFollowsPinAndHide() async throws {
    let (demo, workspace) = try await open()
    let roster = RosterModel(workspace: workspace)
    let follow = Task { await roster.follow() }
    defer { follow.cancel() }
    try await eventually("five bots") { roster.faces.count == 5 }
    try await eventually("pinned") { roster.sections.first?.entries.first?.id == "sage" }
    #expect(roster.sections.map(\.id) == ["rest"])
    let quill = try #require(roster.sections[0].entries.first { $0.id == "quill" })
    #expect(quill.waiting == 1)
    await roster.hide("pixel", true)
    #expect(roster.hidden.map(\.id) == ["pixel"])
    try await eventually("the daemon has it") {
      guard case .object(let value)? = await demo.daemon.state["roster"]?.value else {
        return false
      }
      return value["hidden"] == .array([.string("pixel")])
    }
  }

  private func first(_ bot: Slug, _ workspace: Workspace) async throws -> ThreadId? {
    for await content in workspace.store.observeRoster() {
      if let thread = content.threads.first(where: { $0.thread.bot == bot }) { return thread.id }
    }
    return nil
  }
}
