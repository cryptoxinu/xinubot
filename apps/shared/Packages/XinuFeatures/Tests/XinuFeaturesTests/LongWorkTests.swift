import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

@MainActor @Suite struct LongWorkTests {
  private func follow(_ scene: String) async throws -> (Demo, ThreadModel, Task<Void, Never>) {
    let (demo, workspace) = try await open(.scene(scene))
    let talk = await demo.daemon.threads.first { $0.title == "Sorting the photos" }
    let model = ThreadModel(try #require(talk).id, workspace: workspace)
    return (demo, model, Task { await model.follow() })
  }

  private func works(_ model: ThreadModel) -> [LongWork] {
    model.items.compactMap { if case .work(let work) = $0.row { work } else { nil } }
  }

  /// However many parts it has, it is one row, and it stays that one while more come.
  @Test func allPartsAreOneRow() async throws {
    let (demo, model, task) = try await follow("work")
    defer { task.cancel() }
    try await eventually("it works") { works(model).first?.state == .works }
    let work = try #require(works(model).first)
    #expect(works(model).count == 1)
    #expect(work.parts.count == 3)
    #expect(work.part == 4)
    let id = model.items.first { if case .work = $0.row { true } else { false } }?.id
    var next = try #require(work.parts.last)
    (next.leg, next.line) = (4, "Sorted 2024.")
    let last = next
    await demo.daemon.append(.runLeg(last), in: model.id)
    try await eventually("the fourth line") { works(model).first?.parts.count == 4 }
    #expect(model.items.filter { $0.id == id }.count == 1)
    #expect(works(model).first?.part == 5)
  }

  /// What it wrote down for itself is not shown among the messages.
  @Test func theCheckpointIsNotInTheTalk() async throws {
    let (demo, model, task) = try await follow("work")
    defer { task.cancel() }
    try await eventually("it works") { works(model).first?.state == .works }
    let shown = model.items.count
    let note = MessageRecord(
      id: await demo.daemon.id("msg"), threadId: model.id, role: .system, source: .system,
      blocks: [.text(TextBlock(text: "Done so far", checkpoint: true))], origin: .system,
      createdAt: Date().millis)
    await demo.daemon.add(message: note)
    try await eventually("it is stored") { model.stored.contains(note.id) }
    #expect(model.items.count == shown)
  }

  @Test func stopEndsItAndTheRowSaysSo() async throws {
    let (_, model, task) = try await follow("work")
    defer { task.cancel() }
    try await eventually("it works") { works(model).first?.state == .works }
    await model.stop()
    try await eventually("it is over") { works(model).first?.state == .over }
    #expect(model.items.contains { if case .ended = $0.row { true } else { false } })
  }

  /// The square in the composer ends the job, as its row does. While the job waits for the owner its card alone does, and
  /// without that card there is still a way.
  @Test func oneThingEndsTheJobAndSaysSo() async throws {
    let (_, model, task) = try await follow("work")
    defer { task.cancel() }
    try await eventually("it works") { works(model).first?.state == .works }
    #expect(model.offersStop && model.endsJob)

    let (demo, waiting, other) = try await follow("work_waits")
    defer { other.cancel() }
    try await eventually("it waits with its card") {
      works(waiting).first?.state == .waits && !waiting.content.cards.isEmpty
    }
    #expect(waiting.canStop && !waiting.offersStop && waiting.offersSend)
    let card = try #require(waiting.content.cards.first)
    await demo.daemon.update(card.id) { $0.state = .resolved }
    try await eventually("the card is answered and the job is there still") {
      waiting.offersStop && waiting.endsJob
    }
  }

  /// An answer that is being written is no job.
  @Test func anAnswerIsStoppedAndNoJobEnds() async throws {
    let (demo, workspace) = try await open()
    let talk = await demo.daemon.threads.first { $0.bot == "post" }
    let model = ThreadModel(try #require(talk).id, workspace: workspace)
    let task = Task { await model.follow() }
    defer { task.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("it works") { model.offersStop }
    #expect(!model.endsJob)
  }

  @Test func theHeadIsWrittenByTheApp() async throws {
    func leg(_ number: Int) -> RunLeg {
      RunLeg(
        runId: "run_1", leg: number, line: "", task: number == 1 ? "" : "Sort the photos",
        spentMicro: 1_200_000, limitMicro: 5_000_000, startedAt: 0)
    }
    let hours = Date(millis: 80 * 60_000)
    func work(_ legs: [RunLeg], _ state: LongWork.State) -> LongWork {
      LongWork(run: "run_1", parts: legs, toldAt: 60 * 60_000, state: state)
    }
    let line = LongWorkRow.line(work([leg(1), leg(2)], .works), now: hours)
    #expect(line.hasPrefix("Part 3 · "))
    #expect(line.contains("20"))
    #expect(line.hasSuffix("1.20 of \(OwnerWords.money(5_000_000))"))
    #expect(LongWorkRow.line(work([leg(1), leg(2)], .waits), now: hours).hasPrefix("Part 2 · "))
    let over = work([leg(1), leg(2)], .over)
    #expect(LongWorkRow.line(over, now: hours) == LongWorkRow.line(over, now: hours + 9_999))
    #expect(LongWorkRow.title(work([leg(1)], .works)) == "Long work")
  }

  @Test func theLineSaysWhatItWaitsFor() async throws {
    let (demo, model, task) = try await follow("work_waits")
    defer { task.cancel() }
    try await eventually("it waits") { works(model).first?.state == .waits }
    let run = try #require(model.content.run)
    // The card has the one button that ends it, so the row has none.
    #expect(works(model).first?.isAsked == true)
    // $4.62 of $5.00 are spent, so the limit is not reached yet.
    #expect(WorkingLine.words(run) == "Little is left of a limit, so it waits for you")
    for (reason, words) in [
      ("budget_spent", "A spending limit is reached. It waits for you"),
      ("budget_closed", "It may spend no more for now. It waits for you"),
    ] {
      await demo.daemon.run(run.id, .needsOwner, needs: .limit, reason: reason, in: model.id)
      try await eventually("it says how much is left") {
        model.content.run.map { WorkingLine.words($0) } == words
      }
    }
    await demo.daemon.run(run.id, .needsOwner, needs: .limit, reason: "provider", in: model.id)
    try await eventually("it waits for its model") {
      model.content.run.map { WorkingLine.words($0) } == "Waits for its model and goes on by itself"
    }
  }

  // MARK: Wishes

  @Test func whatIsSharedIsTheRowsAndNothingElse() async throws {
    let (demo, workspace) = try await open()
    await demo.daemon.turn {
      $0.wishes = [
        WishRecord(
          kind: .notBuilt, tool: "calendar", operation: "move", what: "Moving an event", count: 6,
          day: "2026-12-24"),
        WishRecord(
          kind: .notBuilt, tool: "connector", operation: "call", count: 1, day: "2026-12-20"),
      ]
    }
    let model = WishesModel(host: workspace)
    await model.load()
    let wishes = try #require(model.wishes)
    #expect(
      WishWords.shared(wishes) == """
        not_built calendar.move ×6: Moving an event
        not_built connector.call ×1
        """)
    #expect(WishWords.title(wishes[1]) == "Something in a connected app")
  }
}
