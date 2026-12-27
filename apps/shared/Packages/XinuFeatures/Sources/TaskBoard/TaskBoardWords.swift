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

  static func cost(_ task: TaskRecord) -> String? {
    task.limitMicro.map { "Up to \(Money.words($0))" }
  }

  static func given(_ task: TaskRecord, now: Date) -> String {
    "Given \(Words.at(Date(millis: task.createdAt), now: now))"
  }

  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error else { return Words.problem(error) }
    return switch body.code {
    case .conflict: "It was done before it could be stopped."
    case .notFound: "This task is no longer there."
    default: Words.problem(error)
    }
  }
}
