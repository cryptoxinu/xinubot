import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// What the app says of a call to a business: on its card, on the sheet that is signed and in the list of what waits.
enum CallWords {
  static func number(_ number: String) -> String { VerifiedCall.inWriting(number) }

  static func question(_ call: CallCard) -> String {
    switch call.step {
    case .number: "Where can they call you back?"
    case .code: "Type the code that was sent to you"
    case .sheet: "Call \(call.business)?"
    case .checking: "Checking everything once more"
    case .calling: "Calling \(call.business)"
    case .over: over(call.outcome)
    case .unknown: "A call"
    }
  }

  static func over(_ outcome: CallOutcome?) -> String {
    switch outcome {
    case .done: "They answered"
    case .busy: "The line was busy"
    case .noAnswer: "Nobody answered"
    case .failed: "The call did not go through"
    case .notCalled: "Nothing was dialled"
    case .closed: "Closed. Nobody is called"
    // The Mac says "unknown" by this very word, and a word that this app does not know proves no more.
    case .unknown, nil: "Nobody can say whether this call took place"
    }
  }

  static func symbol(_ call: CallCard) -> String {
    guard call.step == .over else { return "phone" }
    return switch call.outcome {
    case .done: "checkmark"
    case .closed, .busy, .noAnswer: "phone"
    default: "exclamationmark.triangle"
    }
  }

  /// Who is called, and where.
  static func line(_ call: CallCard) -> String { "\(call.business), \(number(call.number))" }

  static let act = "Call once"
  /// What the system shows while it looks at the face.
  static func prompt(_ call: VerifiedCall) -> String { "Call \(call.sheet.business) once" }

  // MARK: The sheet

  static func about(_ about: CallSheet.About) -> String {
    switch about {
    case .table: "A table"
    case .openingHours: "Opening hours"
    case .appointment: "An appointment"
    case .question: "A question"
    }
  }

  static func list(_ all: [String]) -> String {
    all.isEmpty ? "Nothing" : all.joined(separator: "\n")
  }

  /// The only kind of number that a sheet can have.
  static let kind = "A landline in the United States. The business pays nothing for the call"

  static func hours(_ hours: CallHours) -> String {
    let times = hours.open.map { "\(days($0.days)), \($0.from) to \($0.to)" }
    return (times + ["In the time zone \(hours.zone)", "Its page says: “\(hours.said)”"])
      .joined(separator: "\n")
  }

  /// 0 is Sunday. The names are written out, as three days in a row are read more surely than "Mon-Wed".
  private static func days(_ days: [Int]) -> String {
    let names = [
      "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]
    return days.map { names.indices.contains($0) ? names[$0] : "Day \($0)" }
      .joined(separator: ", ")
  }

  static func longest(_ seconds: Int) -> String {
    let words = seconds % 60 == 0 ? minutes(seconds / 60) : "\(seconds) seconds"
    return "\(words). Then the line hangs up by itself"
  }

  private static func minutes(_ count: Int) -> String {
    count == 1 ? "1 minute" : "\(count) minutes"
  }

  static func most(_ micro: Int) -> String {
    "\(money(micro)), for the last look-ups, the line and the voice together"
  }

  /// Rounded up: a sheet never names less than what it allows.
  static func money(_ micro: Int) -> String {
    (Double((micro + 9_999) / 10_000) / 100).formatted(.currency(code: "USD"))
  }

  static func lookUps(_ lookUps: CallLookUps) -> String? {
    guard lookUps.count > 0 else { return nil }
    let count = lookUps.count == 1 ? "1 look-up" : "\(lookUps.count) look-ups"
    return "\(money(lookUps.micro)) for \(count) of the number. The price above does not hold it"
  }

  static let once =
    "This is for one call. If the line is busy, or nobody can say whether the call took place, nothing dials again without a new signature."
  static let kept =
    "The call is not recorded, and what is said is not written down. A short note says what came of it."

  // MARK: Afterwards

  static func cost(_ call: CallCard) -> String? {
    let time = call.seconds.flatMap { $0 == 0 ? nil : "\($0 / 60) min \($0 % 60) s" }
    let parts = [time, call.costMicro.map(money)].compactMap(\.self)
    return parts.isEmpty ? nil : parts.joined(separator: ", ")
  }
}
