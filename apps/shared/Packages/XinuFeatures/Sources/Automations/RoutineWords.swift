import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the pages of routines say. When one starts and what it costs comes in words from the Mac.
enum RoutineWords {
  static let title = "Routines"
  static let card = "What your bots do by themselves"
  static func card(_ bot: String) -> String { "What \(bot) does by itself" }
  static let sayIt = "Change it in words"
  static let startNow = "Run now"
  static let tryCheck = "Try its check"
  static let startAgain = "Start it again"
  static let approve = "Approve it"
  static let changeWaits =
    "A change waits for your approval. Until then it goes on as you approved it."

  static func approve(_ count: Int) -> String { count == 1 ? "Approve it" : "Approve \(count)" }
  static func asking(_ count: Int) -> String {
    count == 1 ? "1 waits for you" : "\(count) wait for you"
  }

  static func state(_ state: RoutineState) -> String {
    switch state {
    case .on: "On"
    case .off: "Off"
    case .held: "Held"
    case .needsApproval: "Needs your approval"
    }
  }

  /// The cause, and what ends it. `said`: the words of the Mac, for a cause that this app does not know.
  static func hold(_ cause: String, said: String? = nil) -> String {
    let approve = "It goes on once you approve it again."
    return switch cause {
    case "owner": "You paused it. Start it again when you like."
    case "budget": "It reached its spending limit twice. \(approve)"
    case "restore": "Your Mac came back from a backup. \(approve)"
    case "unread": "Its last three results were not opened. It goes on once you open one."
    case "failures": "It failed ten times in a row. \(approve)"
    case "mandate": "What it could do without asking has ended. \(approve)"
    case "check_failed": "Its check failed, and so did the repair. \(approve)"
    case "model": "What was chosen to think for it is gone. \(approve)"
    case "device":
      "A device that was never yours made or changed it. Approve it again only if you want it."
    case _ where cause.hasPrefix("account:"):
      "One of its connections does not work or is paused. It goes on once that works again."
    default: MarkedText.legible(said ?? "Your Mac holds it back and gave no reason.")
    }
  }

  static func next(_ view: AutomationView, now: Date) -> String? {
    view.next.first.map { "Next \(Words.at(Date(millis: $0), now: now))" }
  }

  static func last(_ last: AutomationLast, now: Date) -> String {
    let at = Words.at(Date(millis: last.at), now: now)
    return switch last.state {
    case "running": "At work since \(Words.moment(Date(millis: last.at), now: now))"
    case "done": "Ran \(at)"
    case "nothing_to_do": "Ran \(at), with nothing to tell"
    case "gated_out": "Looked \(at), and nothing was new"
    case "failed": "Failed \(at)"
    case "skipped": "Left out \(at)"
    default: "Last seen \(at)"
    }
  }

  static func priority(_ priority: String) -> String {
    switch priority {
    case "low": "low priority"
    case "high": "high priority"
    default: "normal priority"
    }
  }

  /// What it costs and how that is reached, as the Mac worked it out, and how urgent it is.
  static func cost(_ view: AutomationView) -> String {
    let first = MarkedText.legible(view.cost.words)
    let urgent = priority(view.priority)
    return "\(first) \(urgent.prefix(1).uppercased() + urgent.dropFirst())."
  }

  static func saved(_ answer: AutomationPutAnswer, wasApproved: Bool) -> String {
    if answer.free { return "Saved. It goes on with the change." }
    return wasApproved
      ? "Saved. It goes on as you approved it, until you approve the change."
      : "Saved. It starts once you approve it."
  }

  /// The routine by the name that the owner knows and the one that its bot knows.
  static func about(_ view: AutomationView) -> String {
    "the routine “\(MarkedText.legible(view.name))” (\(view.slug))"
  }

  static let checkAsk = "Try its check once now, tell me what it says, and change nothing."

  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error else { return Words.problem(error) }
    switch (body.code, body.details?["field"]) {
    case (.conflict, _): return "It does not start now. Something about it changed."
    case (.notFound, _): return "This routine is no longer there."
    case (.invalidArgument, .string("budget")?):
      return "This limit does not work. Choose another one."
    case (.invalidArgument, _): return "Your Mac did not take this change. Say it in words instead."
    default: return Words.problem(error)
    }
  }

  /// Whether the same once more can help. What the Mac refused for good is not offered again.
  static func canTryAgain(_ error: any Error) -> Bool {
    if case DaemonError.refused(let body) = error { return body.retryable }
    return error is TransportError
  }
}
