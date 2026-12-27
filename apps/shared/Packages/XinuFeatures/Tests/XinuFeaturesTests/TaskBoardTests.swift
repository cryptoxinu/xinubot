import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The tasks between bots: read, opened and stopped, and nothing else (L25, rule 37).
@MainActor @Suite struct TaskBoardTests {
  private static func path(_ state: String, after: String? = nil, bot: String? = nil) -> String {
    ReadPath.path("/tasks", ["state": state, "bot": bot, "after": after])
  }
  private func show(
    _ tasks: [TaskRecord], on host: HarnessHost, next: [TaskState: String] = [:], bot: Slug? = nil
  ) throws {
    for state in TaskBoardModel.states {
      host.answers[Self.path(state.rawValue, bot: bot)] = try JSONEncoder().encode(
        TasksPage(tasks: tasks.filter { $0.state == state }, next: next[state]))
    }
  }
  private func opened() async throws -> (host: HarnessHost, stage: Stage, model: TaskBoardModel) {
    let host = HarnessHost()
    try show(Samples.board(), on: host)
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = TaskBoardModel(bot: nil, stage: stage)
    await model.load()
    #expect(model.isLoaded && model.problem == nil)
    return (host, stage, model)
  }
  private func task(_ id: TaskId, in model: TaskBoardModel) throws -> TaskRecord {
    try #require(model.groups.flatMap(\.tasks).first { $0.id == id })
  }

  @Test func theyStandByHowFarTheyAre() async throws {
    let (_, _, model) = try await opened()
    #expect(model.groups.map(\.state) == [.claimed, .open, .done, .cancelled])
    #expect(
      model.groups.map { $0.tasks.map(\.id) } == [["tsk_1"], ["tsk_2"], ["tsk_3"], ["tsk_4"]])
    #expect(Set(TaskBoardModel.states.map(TaskBoardWords.state)).count == 4)
  }

  @Test func aRowSaysWhoForWhomUntilWhenAndForHowMuch() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let task = Samples.boardTask("tsk_1", "Lamps", .claimed, now: now)
    #expect(TaskBoardWords.way(task) { $0.uppercased() } == "POPPY → ATLAS")
    #expect(TaskBoardWords.lease(task, now: now)?.hasPrefix("Has it until") == true)
    #expect(TaskBoardWords.lease(task, now: now + 3600)?.hasPrefix("Not heard from") == true)
    let limit = "up to \(Money.words(500_000))"
    #expect(TaskBoardWords.cost(task) == "Cost \(Money.words(120_000)) so far, \(limit)")
    var guessed = task
    guessed.spent?.estimated = true
    #expect(TaskBoardWords.cost(guessed) == "About \(Money.words(120_000)) so far, \(limit)")
    guessed.spent = nil
    #expect(TaskBoardWords.cost(guessed) == "Cost not known, \(limit)", "nothing is guessed")
    var own = Samples.boardTask("tsk_2", "Trains", .open, now: now)
    (own.fromBot, own.toBot) = (nil, nil)
    #expect(TaskBoardWords.way(own) { $0 } == "You → any bot")
    #expect(
      TaskBoardWords.lease(own, now: now) == nil && TaskBoardWords.cost(own) == "Cost not known")
  }

  @Test func stopEndsTheOneThatWasMeant() async throws {
    let (host, _, model) = try await opened()
    var after = Samples.board()
    after[0].state = .cancelled
    let one = try task("tsk_1", in: model)
    try show(after, on: host)
    await model.stop(one)
    #expect(host.sentNow.map(\.route) == ["POST /tasks/tsk_1/cancel"])
    #expect(host.sentNow.first?.kind == .cancel, "it never waits behind the rest")
    #expect(try task("tsk_1", in: model).state == .cancelled)
    #expect(try task("tsk_2", in: model).state == .open)
  }

  @Test func whatIsOverCannotBeStopped() async throws {
    let (host, _, model) = try await opened()
    for id in ["tsk_3", "tsk_4"] { await model.stop(try task(id, in: model)) }
    #expect(host.tries == 0)
  }

  @Test func oneThatWasDoneFirstSaysSo() async throws {
    let (host, _, model) = try await opened()
    host.refusal = DaemonError.refused(
      ErrorBody(code: .conflict, message: "", retryable: false))
    await model.stop(try task("tsk_2", in: model))
    #expect(model.refused["tsk_2"] == "It was over before it could be stopped.")
    #expect(model.refused.count == 1)
  }

  @Test func aTapOpensTheTalkInWhichItIsWorkedOn() async throws {
    let (host, stage, model) = try await opened()
    model.open(try task("tsk_2", in: model))
    #expect(stage.talk == nil, "nobody has begun it")
    model.open(try task("tsk_1", in: model))
    #expect(stage.talk == "thr_shop")
    #expect(host.tries == 0)
  }

  // MARK: What it costs while it is at work

  private struct Over: Error {}
  private final class Seen {
    var (paid, pauses) = (0, 0)
    var asked: [String] = []
  }

  /// Many amounts in one moment are one look, nothing new is none, and a page that is closed asks no more.
  @Test func theCostFollowsWhileOneIsAtWork() async throws {
    let (host, _, model) = try await opened()
    #expect(model.isAtWork)
    let seen = Seen()
    host.whenRead = { seen.asked.append($0) }
    let look: @MainActor () async throws -> Void = {
      seen.pauses += 1
      switch seen.pauses {
      case 1: #expect(seen.asked.isEmpty)
      case 2:
        seen.paid += 20
        var now = Samples.board()
        now[0].spent = TaskSpent(costMicro: 340_000)
        try self.show(now, on: host)
      case 3: #expect(seen.asked == [Self.path("claimed")], "one look at what is at work, no more")
      case 4: #expect(seen.asked.count == 1, "nothing was paid for since")
      default: throw Over()
      }
    }
    await model.followSpending({ seen.paid }, pause: look)
    #expect(seen.pauses == 5 && seen.asked.count == 1)
    #expect(try task("tsk_1", in: model).spent?.costMicro == 340_000)
    #expect(model.groups.map(\.state) == [.claimed, .open, .done, .cancelled])
  }

  @Test func withNothingAtWorkNothingIsFollowed() async throws {
    let (host, _, model) = try await opened()
    try show(Array(Samples.board().dropFirst()), on: host)
    await model.load()
    #expect(!model.isAtWork)
  }

  /// What goes on is read whole, as each of it can be stopped. Of the rest the owner asks for more.
  @Test func everyPageOfWhatGoesOnIsRead() async throws {
    let (host, _, model) = try await opened()
    try show(Samples.board(), on: host, next: [.open: "o2", .done: "d2"])
    let open = Samples.boardTask("tsk_5", "A later one", .open)
    let done = Samples.boardTask("tsk_6", "An older one", .done)
    host.answers[Self.path("open", after: "o2")] = try JSONEncoder().encode(
      TasksPage(tasks: [open]))
    host.answers[Self.path("done", after: "d2")] = try JSONEncoder().encode(
      TasksPage(tasks: [done]))
    await model.load()
    #expect(model.groups[1].tasks.map(\.id) == ["tsk_2", "tsk_5"] && !model.groups[1].hasEarlier)
    #expect(model.groups[2].tasks.map(\.id) == ["tsk_3"] && model.groups[2].hasEarlier)
    await model.earlier(.done)
    #expect(model.groups[2].tasks.map(\.id) == ["tsk_3", "tsk_6"] && !model.groups[2].hasEarlier)
  }

  /// It was done between two answers.
  @Test func oneThatMovedOnStandsOnlyOnce() async throws {
    let (host, _, model) = try await opened()
    var twice = Samples.board()
    twice.append(Samples.boardTask("tsk_1", "Compare the prices of three lamps", .done))
    try show(twice, on: host)
    await model.load()
    #expect(try task("tsk_1", in: model).state == .done)
    #expect(model.groups.flatMap(\.tasks).filter { $0.id == "tsk_1" }.count == 1)
  }

  @Test func thePageOfOneBotAsksForItsOwn() async throws {
    let host = HarnessHost()
    try show([Samples.boardTask("tsk_1", "Lamps", .open)], on: host, bot: "atlas")
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = TaskBoardModel(bot: "atlas", stage: stage)
    await model.load()
    #expect(model.groups.map(\.state) == [.open])
    #expect(!TaskBoardModel(bot: nil, stage: stage).isLoaded, "it is not the page of all")
  }

  @Test func withoutTheMacTheBoardStaysAndStopRests() async throws {
    let (host, stage, model) = try await opened()
    host.link = .unreachable
    host.failure = TransportError.unreachable
    let again = TaskBoardModel(bot: nil, stage: stage)
    #expect(again.groups == model.groups)
    await again.load()
    #expect(again.groups == model.groups && again.problem != nil && !again.canStop)
    await again.stop(try task("tsk_1", in: again))
    #expect(host.tries == 0)
  }
}
