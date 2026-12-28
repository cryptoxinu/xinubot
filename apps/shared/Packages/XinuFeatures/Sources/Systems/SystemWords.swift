import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the pages of systems say. How one stands, when a step runs and what came of it are sentences of the Mac.
enum SystemWords {
  static let title = "Systems"
  static let symbol = "gearshape.2"
  static let card = "What your bots built for you"
  static func card(_ bot: String) -> String { "What \(bot) built for you" }

  static let pause = "Pause it"
  static let goOn = "Let it go on"
  static let rollBack = "Back to the version before"
  static let remove = "Remove it"
  static let bringBack = "Bring it back"
  static let sayIt = "Change it in words"
  static let runNow = "Run now"
  static let notNow = "It cannot start now."
  static let evenSo = "I know it, use it"
  static let earlierBooks = "Earlier books"

  /// What the Mac holds until the owner has looked. One that is paused was meant to be, and asks for nothing.
  private static let waits = "Needs you"

  static func state(_ system: SystemView) -> String {
    switch system.state {
    case .on:
      switch system.health {
      case .failing: "Failing"
      case .late: "Late"
      case .held: waits
      case .ok, .paused, .stopped, .unknown: "On"
      }
    case .paused: "Paused"
    case .held: waits
    case .stopped: "Off"
    case .removed: "Removed"
    case .unknown: "Unknown"
    }
  }

  /// What is wrong with it in a sentence of the Mac, or what it did last.
  static func line(_ system: SystemView, now: Date) -> String {
    if let words = system.healthWords { return MarkedText.legible(words) }
    if let next = system.steps.compactMap(\.next).min() {
      return "Next \(Words.at(Date(millis: next), now: now))"
    }
    return system.steps.lazy.compactMap(\.line).first.map(MarkedText.legible)
      ?? "It waits until you start it."
  }

  static func when(_ step: SystemStep) -> String {
    let when = MarkedText.legible(step.when)
    return when.prefix(1).uppercased() + when.dropFirst()
  }

  /// Under when a step runs: when the owner hears of it, and how it went last.
  static func about(_ step: SystemStep) -> String? {
    let tells = step.tells.map { "Tells you when: \(MarkedText.legible($0))." }
    let words = [step.held ?? step.line, tells].compactMap { $0.map(MarkedText.legible) }
    return words.isEmpty ? nil : words.joined(separator: "\n")
  }

  static func page(_ page: SystemPagePlace, now: Date) -> String {
    if page.removed == true { return "Removed" }
    guard let at = page.writtenAt else { return "Not drawn yet" }
    return "Drawn \(Words.at(Date(millis: at), now: now))"
  }

  /// Where it reads, and what it cannot do. The sheet says the same before anybody signs.
  static func reach(_ system: SystemView) -> String {
    let hosts = hosts(system)
    let reads = hosts.isEmpty ? "It reads nothing from the web." : "It reads \(hosts.formatted())."
    let signed = system.why == .signed ? " You signed for that." : ""
    return "\(reads)\(signed) It is code on your Mac and asks no model."
  }

  static func hosts(_ system: SystemView) -> [String] {
    system.inputs.compactMap { URL(string: $0)?.host() }
      .reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
  }

  static func days(_ book: SystemBook) -> String {
    "\(book.days == 1 ? "1 day" : "\(book.days) days") with play money"
  }

  /// A book that ended when another start or currency began a new one.
  static func closed(_ book: SystemBook) -> String {
    "It began with \(book.start) and ended after \(days(book))."
  }

  /// All runs that a strip of marks shows, for one who cannot see it.
  static func runs(_ runs: [SystemRun]) -> String {
    func count(_ result: SystemRun.Result) -> Int { runs.count { $0.result == result } }
    let parts = [
      (count(.report), "told you something"), (count(.nothing), "had nothing to tell"),
      (count(.failed), "failed"),
    ].filter { $0.0 > 0 }.map { "\($0.0) \($0.1)" }
    return "Of the last \(runs.count), \(parts.formatted())."
  }

  static func done(_ state: SystemStateRequest.State, _ name: String) -> String {
    let name = "“\(MarkedText.legible(name))”"
    return switch state {
    case .pause: "\(name) is paused."
    case .resume: "\(name) goes on."
    case .stop: "\(name) is off."
    case .rollback: "\(name) is the version before again."
    case .remove: "\(name) is removed. You can bring it back for 30 days."
    case .restore: "\(name) is back, with all that you entered."
    case .unknown: "\(name) has changed."
    }
  }

  /// The system by the name that the owner knows and the one that its bot knows.
  static func about(_ system: SystemView) -> String {
    "the system “\(MarkedText.legible(system.name))” (\(system.slug))"
  }

  static func isOfStranger(_ error: any Error) -> Bool {
    guard case DaemonError.refused(let body) = error else { return false }
    return body.code == .conflict && body.details?["reason"] == .string("device")
  }

  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error else { return Words.problem(error) }
    switch (body.code, body.details?["reason"]) {
    case (.conflict, .string("needs_signature")?):
      return "The version before reads other addresses. Ask its bot for it, and sign there."
    case (.conflict, .string("not_now")?): return notNow
    case (.conflict, .string("device")?):
      return
        "A device that was never yours had a part in that version. Look at it before you use it."
    case (.notFound, _): return "This is no longer there."
    default: return Words.problem(error)
    }
  }
}
