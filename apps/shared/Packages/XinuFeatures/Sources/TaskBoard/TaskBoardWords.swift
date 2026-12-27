import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the page of tasks says.
enum TaskBoardWords {
  static let title = "Tasks between bots"
  static let card = "What one bot gave to another"
  static let stopQuestion = "Stop this task?"
  static let stopLine = "The bot stops working on it. What it did so far stays."

  static func state(_ state: TaskState) -> String {
    switch state {
    case .claimed: "At work"
    case .open: "Waiting for a bot"
    case .done: "Done"
    case .cancelled: "Stopped"
    case .unknown: "Something else"
    }
  }

  /// Who gave it to whom. A task without a sender is the owner's own.
  static func way(_ task: TaskRecord, name: (Slug) -> String) -> String {
    let from = task.fromBot.map(name) ?? "You"
    return "\(from) → \(task.toBot.map(name) ?? "any bot")"
  }

  /// Until when the bot has it, while one works on it.
  static func lease(_ task: TaskRecord, now: Date) -> String? {
    guard task.state == .claimed, let until = task.leaseUntil else { return nil }
    let end = Date(millis: until)
    return end > now
      ? "Has it until \(Words.moment(end, now: now))"
      : "Not heard from since \(Words.moment(end, now: now))"
  }

  /// What it has cost so far, and the most that it may. Nothing is guessed where the Mac does not know.
  static func cost(_ task: TaskRecord) -> String {
    let spent = task.spent.map {
      ($0.estimated == true ? "About " : "Cost ") + Money.words($0.costMicro) + " so far"
    }
    let limit = task.limitMicro.map { "up to \(Money.words($0))" }
    return [spent ?? "Cost not known", limit].compactMap(\.self).joined(separator: ", ")
  }

  static func given(_ task: TaskRecord, now: Date) -> String {
    "Given \(Words.at(Date(millis: task.createdAt), now: now))"
  }

  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error else { return Words.problem(error) }
    let isOver = body.details?["state"].map { $0 == .string("done") || $0 == .string("cancelled") }
    return switch body.code {
    case .conflict where isOver == false:
      "It changed hands, or is further by now, so nothing was stopped. This is how it is now."
    case .conflict: "It was over before it could be stopped."
    case .notFound: "This task is no longer there."
    default: Words.problem(error)
    }
  }
}
