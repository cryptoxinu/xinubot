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
    let thread = try #require(try await first("poppy", workspace))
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
        case .message(let message) where message.role == .owner: ids.insert(row.id)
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
    let thread = try #require(try await first("poppy", workspace))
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

  /// In a quiet talk nothing else changes, and what was said before still comes in.
  @Test func olderWordsComeWithoutAnotherChange() async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let start = Date(timeIntervalSinceNow: -200 * 60)
    for index in 0..<200 {
      let date = start + Double(index) * 60
      let id = await demo.daemon.id("msg", at: date)
      await demo.daemon.add(
        message: MessageRecord(
          id: id, threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: "Number \(index)"))], origin: .agent,
          createdAt: date.millis))
    }
    try await eventually("all of them are on this device") {
      try await workspace.store.thread(thread, limit: 1000).messages.count >= 200
    }
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    try await Task.sleep(for: .milliseconds(200))
    for pages in 2...3 {
      await model.loadOlder()
      try await eventually("page \(pages)") { model.content.messages.count == pages * 60 }
    }
  }

  @Test func aLongRunOffersAnotherThread() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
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
      try #require(try await first("poppy", workspace)), workspace: workspace)
    let before = await demo.daemon.uploads
    model.attach(Data(count: 51 * 1024 * 1024), name: "film.mov", mediaType: "video/quicktime")
    #expect(model.attachments.isEmpty)
    #expect(model.problem?.contains("50 MB") == true)
    #expect(await demo.daemon.uploads == before)
  }

  @Test func aMessageThatIsTooLongStaysInTheField() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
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
    try await eventually("pinned") { roster.pinned.map(\.id) == ["poppy"] }
    let post = try #require(roster.others.first { $0.id == "post" })
    #expect(post.needs.count == 1)
    await roster.hide("scout", true)
    #expect(roster.hidden.map(\.id) == ["scout"])
    try await eventually("the daemon has it") {
      guard case .object(let value)? = await demo.daemon.state["roster"]?.value else {
        return false
      }
      return value["hidden"] == .array([.string("scout")])
    }
  }

  private func first(_ bot: Slug, _ workspace: Workspace) async throws -> ThreadId? {
    for await content in workspace.store.observeRoster() {
      if let thread = content.threads.first(where: { $0.thread.bot == bot }) { return thread.id }
    }
    return nil
  }
}
