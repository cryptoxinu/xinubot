import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The tasks as the Mac said them last. They stand while the app is open, so that the page is never empty on its way.
@MainActor @Observable
final class TaskShelf {
  /// By state, the newest first.
  fileprivate(set) var tasks: [TaskState: [TaskRecord]]?
  /// Where the older ones of a state begin.
  fileprivate(set) var next: [TaskState: String] = [:]

  /// The page of one bot and the page of all have each their own.
  static func of(_ stage: Stage, bot: Slug?) -> TaskShelf {
    stage.lasting("task_board.\(bot ?? "")") { TaskShelf() }
  }
}

/// What the bots do for each other. It can be read, and one that is not over can be stopped. Nothing else is done here.
@MainActor @Observable
final class TaskBoardModel {
  struct Group: Equatable {
    let state: TaskState
    let tasks: [TaskRecord]
    let hasEarlier: Bool
  }

  /// In the order of the page: what goes on comes first.
  static let states: [TaskState] = [.claimed, .open, .done, .cancelled]
  /// These are read whole, however many pages they have, since each of them can be stopped.
  private static let whole: Set<TaskState> = [.claimed, .open]
  /// A Mac that always names another page is not followed for ever.
  private static let mostPages = 40

  private(set) var problem: String?
  private(set) var isStopping: TaskId?
  private(set) var refused: [TaskId: String] = [:]
  private(set) var isReadingEarlier = false

  let bot: Slug?
  @ObservationIgnored let stage: Stage
  @ObservationIgnored private let clock: () -> Date
  @ObservationIgnored private var generation = 0
  private let shelf: TaskShelf

  init(bot: Slug?, stage: Stage, now: @escaping () -> Date = { .now }) {
    (self.bot, self.stage, clock) = (bot, stage, now)
    shelf = .of(stage, bot: bot)
  }

  var now: Date { clock() }
  var isLoaded: Bool { shelf.tasks != nil }
  /// "Stop" goes out also to a Mac that is too old for the rest.
  var canStop: Bool { stage.host.link.takesStop && isStopping == nil }

  var groups: [Group] {
    Self.states.compactMap { state in
      let tasks = shelf.tasks?[state] ?? []
      return tasks.isEmpty
        ? nil : Group(state: state, tasks: tasks, hasEarlier: shelf.next[state] != nil)
    }
  }

  func load() async {
    generation += 1
    let mine = generation
    do {
      var tasks: [TaskState: [TaskRecord]] = [:]
      var next: [TaskState: String] = [:]
      for state in Self.states {
        var page = try await read(state, after: nil)
        var all = page.tasks
        var pages = 1
        while Self.whole.contains(state), let after = page.next, pages < Self.mostPages {
          page = try await read(state, after: after)
          all += page.tasks
          pages += 1
        }
        (tasks[state], next[state]) = (all, page.next)
      }
      // A later look has the newer answer.
      guard mine == generation else { return }
      (shelf.tasks, shelf.next, problem) = (Self.once(tasks), next, nil)
    } catch is CancellationError {} catch {
      if mine == generation { problem = Words.problem(error) }
    }
  }

  /// One that moved on between two answers is in both of them. It stands where it is further.
  private static func once(_ all: [TaskState: [TaskRecord]]) -> [TaskState: [TaskRecord]] {
    var seen: Set<TaskId> = []
    var result: [TaskState: [TaskRecord]] = [:]
    for state in [TaskState.cancelled, .done, .claimed, .open] {
      result[state] = (all[state] ?? []).filter { seen.insert($0.id).inserted }
    }
    return result
  }

  func earlier(_ state: TaskState) async {
    guard !isReadingEarlier, let after = shelf.next[state] else { return }
    isReadingEarlier = true
    defer { isReadingEarlier = false }
    let mine = generation
    do {
      let page = try await read(state, after: after)
      // The list was read anew in the meantime, and this page would leave a gap in it.
      guard mine == generation else { return }
      let known = Set(shelf.tasks?[state]?.map(\.id) ?? [])
      shelf.tasks?[state, default: []] += page.tasks.filter { !known.contains($0.id) }
      (shelf.next[state], problem) = (page.next, nil)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  private func read(_ state: TaskState, after: String?) async throws -> TasksPage {
    try JSONDecoder().decode(
      TasksPage.self,
      from: await stage.host.read(
        ReadPath.path("/tasks", ["state": state.rawValue, "bot": bot, "after": after])))
  }

  /// Ends the task and what works on it.
  func stop(_ task: TaskRecord) async {
    guard canStop, task.canBeStopped else { return }
    isStopping = task.id
    defer { isStopping = nil }
    refused[task.id] = nil
    do {
      _ = try await stage.host.now(
        Mutation(kind: .cancel, route: "POST /tasks/\(task.id)/cancel", threadId: task.threadId))
    } catch is CancellationError {} catch {
      refused[task.id] = TaskBoardWords.problem(error)
    }
    // Also after a refusal: it may be over already.
    await load()
  }

  /// The talk in which it is worked on. What a task started of its own leads to the same one.
  func open(_ task: TaskRecord) {
    guard let thread = task.threadId else { return }
    stage.talk = thread
  }
}

extension TaskRecord {
  var canBeStopped: Bool { state == .open || state == .claimed }

  /// The most that it may cost. Only some have a limit of their own.
  var limitMicro: Int? {
    if case .integer(let micro)? = body["budgetMicro"], micro > 0 { Int(micro) } else { nil }
  }
}
