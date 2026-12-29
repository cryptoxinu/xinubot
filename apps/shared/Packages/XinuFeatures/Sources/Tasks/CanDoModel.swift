import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore

/// What a bot can do, as the daemon tells it when the page opens and after each change made here.
@MainActor @Observable
final class CanDoModel {
  struct Removed: Equatable {
    let title: String
    let undo: Mutation
  }

  let bot: Slug
  private(set) var tasks: [TaskRow] = []
  /// What it learned, changed and let go over time, the newest first.
  private(set) var learnt: [LearntRow] = []
  private(set) var notes: [Slug: TaskNote] = [:]
  private(set) var isLoaded = false
  /// Why there is nothing to show, in one sentence.
  private(set) var problem: String?
  /// What was removed here last, for as long as the page is open.
  private(set) var removed: Removed?
  @ObservationIgnored private let stage: Stage

  init(bot: Slug, stage: Stage) {
    self.bot = bot
    self.stage = stage
  }

  var taught: [TaskRow] { tasks.filter { $0.madeBy == .owner } }
  var pickedUp: [TaskRow] { tasks.filter { $0.madeBy != .owner } }

  func read() async {
    do {
      let answer = try await stage.host.tasks(of: bot)
      (tasks, learnt) = (answer.tasks, answer.learnt ?? [])
      isLoaded = true
      problem = nil
    } catch is CancellationError {} catch {
      if !isLoaded { problem = Words.problem(error) }
    }
  }

  func read(_ task: Slug) async {
    do { notes[task] = try await stage.host.task(task, of: bot) } catch is CancellationError {
    } catch {
      if notes[task] == nil { stage.problem = Words.problem(error) }
    }
  }

  func remove(_ task: TaskRow) async {
    guard case .object(let answer)? = await change("DELETE", task.name),
      let version = answer["version"]
    else { return }
    let undo = Mutation(
      kind: .other, route: "POST /tasks/\(bot)/\(task.name)/undo",
      body: ["version": version])
    removed = Removed(title: task.title, undo: undo)
    await read()
  }

  func undoRemoval() async {
    guard let removed else { return }
    self.removed = nil
    if await now(removed.undo) != nil { await read() }
  }

  func remove(_ line: TaskLine, of task: Slug) async {
    if await change("DELETE", "\(task)/lines/\(line.id)") != nil { await read(task) }
  }

  func bringBack(_ version: TaskEarlier, of task: Slug) async {
    let answer = await change(
      "POST", "\(task)/bring-back", ["version": .string(version.version)])
    if answer != nil { await read(task) }
  }

  private func change(
    _ method: String, _ path: String, _ body: JSONObject = [:]
  ) async -> JSONValue? {
    await now(Mutation(kind: .other, route: "\(method) /tasks/\(bot)/\(path)", body: body))
  }

  /// The device key is enough: each of these makes the bot do less, or brings back what the owner said.
  private func now(_ mutation: Mutation) async -> JSONValue? {
    do { return try await stage.host.now(mutation) } catch {
      stage.problem = Words.problem(error)
      return nil
    }
  }

  /// Closes the page and hands the rest to the talk: a task is taught and changed by saying it.
  func say(about task: TaskNote? = nil) {
    stage.surface = nil
    stage.wish = Wish(bot: bot, about: task?.title)
  }
}
