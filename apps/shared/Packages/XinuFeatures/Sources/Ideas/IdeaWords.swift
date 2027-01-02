import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the page of ideas says. What an idea is called and asks comes from the Mac.
enum IdeaWords {
  static let title = "Ideas"
  static let card = "Reminders, alerts and summaries"
  static func card(_ bot: String) -> String { "Routines for \(bot)" }
  static let tryIt = "Try it first"
  static let off = "Turn it off"
  static func on(_ idea: ReadyAutomation) -> String {
    idea.on == nil ? "Switch it on" : "Change it"
  }

  /// What it does, or when it does it once it is on.
  static func line(_ idea: ReadyAutomation) -> String {
    idea.on.map { "On, \($0.when)" } ?? idea.line
  }

  /// 0 is Sunday, as the Mac counts.
  static func day(_ day: Int, in calendar: Calendar = .current) -> String {
    let names = calendar.weekdaySymbols
    return names[((day % names.count) + names.count) % names.count]
  }

  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error else { return Words.problem(error) }
    switch (body.code, body.details?["field"]) {
    case (.invalidArgument, .string("at")?): return "That time does not work. Choose another one."
    case (.invalidArgument, .string("about")?): return "Say what it is about, in a few words."
    case (.conflict, _):
      return "Another routine has that name. It hasn’t changed."
    case (.notFound, _): return "This idea is no longer available. Refresh the list."
    default: return Words.problem(error)
    }
  }
}
