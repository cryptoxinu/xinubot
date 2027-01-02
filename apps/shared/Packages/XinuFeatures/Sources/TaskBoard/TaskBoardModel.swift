import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The tasks as the Mac said them last. They stand while the app is open and are kept on this device, so that the page is
/// never empty on its way.
@MainActor @Observable
final class TaskShelf {
  /// By state, the newest first.
  fileprivate var tasks: [TaskState: [TaskRecord]]?
  /// Where the older ones of a state begin.
  fileprivate var next: [TaskState: String] = [:]
  fileprivate var age = ListAge()
  /// Up to which removal the tasks are clean.
  fileprivate var purges = 0

  /// How this device keeps them: each state as the Mac names it.
  struct Copy: Codable, Sendable {
    struct Group: Codable, Sendable {
      let tasks: [TaskRecord]
      let next: String?
    }
    let states: [String: Group]
  }

  fileprivate func show(_ read: ListRead<Copy>, isCopy: Bool) {
    let copy = read.list
    let groups = Dictionary(
      uniqueKeysWithValues: TaskBoardModel.states.compactMap { state in
        copy.states[state.rawValue].map { (state, $0) }
      })
    (tasks, next) = (groups.mapValues(\.tasks), groups.compactMapValues(\.next))
    age = ListAge(readAt: Date(millis: read.readAt), isCopy: isCopy)
    purges = read.purges
  }

  /// Lets go of what may still have words that were removed.
  fileprivate func forget(before purges: Int) {
    guard tasks != nil, self.purges != purges else { return }
    (tasks, next, age) = (nil, [:], ListAge())
  }

  static func name(_ bot: Slug?) -> String { bot.map { "tasks/\($0)" } ?? "tasks" }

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
  /// What was read. After a removal it is nothing until it has been read again, and also while one may have been missed.
  private var tasks: [TaskState: [TaskRecord]]? {
    stage.host.isClean(shelf.purges) ? shelf.tasks : nil
  }
  var isLoaded: Bool { tasks != nil }
  var age: ListAge { isLoaded ? shelf.age : ListAge() }
  /// Not by what is only a copy: the task may be over, or never have been the one that is meant.
  var canStop: Bool { stage.host.link.takesStop && !age.isCopy && isStopping == nil }

  var groups: [Group] {
    Self.states.compactMap { state in
      let tasks = self.tasks?[state] ?? []
      return tasks.isEmpty
        ? nil : Group(state: state, tasks: tasks, hasEarlier: shelf.next[state] != nil)
    }
  }

  func load() async {
    generation += 1
    let mine = generation
    await showCopy()
    let host = stage.host
    if !host.link.takesStop { shelf.age.isCopy = true }
    let asked = now
    do {
      let copy = try await host.readList(TaskShelf.name(bot), at: asked.millis) { try await all() }
      // A later look has the newer answer.
      guard mine == generation else { return }
      shelf.show(copy, isCopy: false)
      problem = nil
    } catch is CancellationError {} catch {
      guard mine == generation else { return }
      shelf.age.isCopy = true
      problem = Words.problem(error)
    }
  }

  /// What this device kept, for as long as the Mac has not answered.
  private func showCopy() async {
    let host = stage.host
    shelf.forget(before: host.purges)
    guard shelf.tasks == nil,
      let copy = await host.copy(of: TaskShelf.name(bot), as: TaskShelf.Copy.self),
      shelf.tasks == nil
    else { return }
    shelf.show(copy, isCopy: true)
  }

  private func all() async throws -> TaskShelf.Copy {
    var tasks: [TaskState: [TaskRecord]] = [:]
    var next: [TaskState: String] = [:]
    for state in Self.states {
      (tasks[state], next[state]) = try await pages(state)
    }
    let groups = Self.once(tasks).map { state, tasks in
      (state.rawValue, TaskShelf.Copy.Group(tasks: tasks, next: next[state]))
    }
    return TaskShelf.Copy(states: Dictionary(uniqueKeysWithValues: groups))
  }

  private func pages(_ state: TaskState) async throws -> (tasks: [TaskRecord], next: String?) {
    var page = try await read(state, after: nil)
    var all = page.tasks
    var pages = 1
    while Self.whole.contains(state), let after = page.next, pages < Self.mostPages {
      page = try await read(state, after: after)
      all += page.tasks
      pages += 1
    }
    return (all, page.next)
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

  // MARK: What it has cost so far

  /// Something is at work, so its cost grows.
  var isAtWork: Bool { tasks?[.claimed]?.isEmpty == false }

  /// Runs while the page is open and something is at work. `spent` goes up with everything that was paid for. However
  /// often that is, the Mac is asked once in each `pause`, and not at all when nothing was.
  func followSpending(
    _ spent: @MainActor () -> Int,
    pause: @MainActor () async throws -> Void = { try await Task.sleep(for: .seconds(5)) }
  ) async {
    var known = spent()
    while (try? await pause()) != nil, !Task.isCancelled {
      let now = spent()
      guard now != known, stage.host.isInSight else { continue }
      known = now
      await readCosts()
    }
  }

  /// Only what is at work, in its place on the page. One that moved on is told of by an event of its own.
  private func readCosts() async {
    let (mine, purges) = (generation, stage.host.purges)
    // Without an answer the last known cost stays, and the next look asks again.
    guard isLoaded, let newest = try? await pages(.claimed).tasks,
      mine == generation, stage.host.isClean(purges)
    else { return }
    let now = Dictionary(newest.map { ($0.id, $0) }, uniquingKeysWith: { one, _ in one })
    // Read before it is written: Swift ends the app when one line does both to an observed property.
    let costed = shelf.tasks?[.claimed]?.map { now[$0.id] ?? $0 }
    shelf.tasks?[.claimed] = costed
  }

  // MARK: Older ones

  func earlier(_ state: TaskState) async {
    guard !isReadingEarlier, isLoaded, let after = shelf.next[state] else { return }
    isReadingEarlier = true
    defer { isReadingEarlier = false }
    let (mine, purges) = (generation, stage.host.purges)
    do {
      let page = try await read(state, after: after)
      // The list was read anew in the meantime, and this page would leave a gap in it. Or words were removed since.
      guard mine == generation, stage.host.isClean(purges) else { return }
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

  /// Ends the task and what works on it, as it stood on the screen. When another bot has it by now, the Mac stops nothing.
  func stop(_ task: TaskRecord) async {
    guard canStop, task.canBeStopped else { return }
    isStopping = task.id
    defer { isStopping = nil }
    refused[task.id] = nil
    do {
      _ = try await stage.host.now(
        Mutation(
          kind: .cancel, route: "POST /tasks/\(task.id)/cancel", body: ["seen": task.seen],
          threadId: task.threadId))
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
  /// Who has it, how far it is and which attempt at it goes on, as the owner has it before them. The same bot can have let
  /// go of it and taken it again since.
  var seen: JSONValue {
    var seen: JSONObject = ["state": .string(state.rawValue)]
    seen["toBot"] = toBot.map { .string($0) }
    seen["claimedBy"] = claimedBy.map { .string($0) }
    return .object(seen)
  }

  var canBeStopped: Bool { state == .open || state == .claimed }

  /// The most that it may cost. Only some have a limit of their own.
  var limitMicro: Int? {
    if case .integer(let micro)? = body["budgetMicro"], micro > 0 { Int(micro) } else { nil }
  }
}
