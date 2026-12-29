import Foundation
import XinuProtocol

/// The four numbers of Apple Health in the owner's words (R-642).
enum HealthDaysWords {
  /// Named in a purge: every number, and all that was made with one.
  static let all = "from:health_days"

  static func name(_ kind: HealthKind) -> String {
    switch kind {
    case .steps: "Steps"
    case .sleep: "Sleep"
    case .pulse: "Resting pulse"
    case .training: "Training"
    case .unknown: "Something this app does not know"
    }
  }

  static func value(_ kind: HealthKind) -> String {
    switch kind {
    case .steps: "How many in a day"
    case .sleep: "How long you slept, on the day you woke"
    case .pulse: "The average of the day"
    case .training: "How long you trained"
    case .unknown: ""
    }
  }

  static func symbol(_ kind: HealthKind) -> String {
    switch kind {
    case .steps: "figure.walk"
    case .sleep: "bed.double"
    case .pulse: "heart"
    case .training: "figure.run"
    case .unknown: "questionmark"
    }
  }

  static func list(_ kinds: [HealthKind]) -> String {
    kinds.map(name).joined(separator: ", ")
  }

  static func day(_ day: OwnDay) -> String {
    guard let date = try? Date(day, strategy: .iso8601.year().month().day()) else { return day }
    var style = Date.FormatStyle.dateTime.day().month(.wide)
    style.timeZone = .gmt
    return date.formatted(style)
  }

  static let promise =
    "One number a day goes to your own Mac, and no single measurement. No model in a cloud ever gets it. A model that runs on your Mac may, and without one Xinu Bot answers with the plain number."
  /// Beside the button that deletes them.
  static let stays =
    "If you take the permission back in Health, no new numbers come. Those of the days before stay on your Mac until you delete them here."
  static let kept = "The numbers are in no backup, neither of your Mac nor of your iPhone."
  /// Said on every visit, for the app has no way to find out.
  static let silence =
    "iOS does not tell Xinu Bot whether you allowed reading. If nothing comes, open Health, tap your picture, then Apps, and look at Xinu Bot."
}
