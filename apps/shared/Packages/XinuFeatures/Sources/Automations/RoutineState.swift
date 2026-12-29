import XinuProtocol

/// How a routine stands, read from what the Mac says of it.
enum RoutineState: Equatable {
  case on, off, held
  /// It never began, or what the owner approved is no longer what would happen.
  case needsApproval
}

/// One reason why a routine stands still, and what ends it.
struct RoutineHold: Equatable {
  enum End: Equatable {
    /// The owner's signature.
    case approval
    /// The connection with this name works again.
    case connection(AccountId)
    /// One of its results is opened.
    case result
    /// A newer Mac holds it for a reason that this app does not know.
    case unknown
  }

  let cause: String
  let words: String
  let end: End
}

extension AutomationView {
  /// Two bots can have a routine of the same short name.
  var place: String { "\(bot)/\(slug)" }

  var state: RoutineState {
    if !holds.isEmpty { return .held }
    // Those that a new bot brings along wait for nobody: they are off until the owner wants them.
    if approvedVersion == nil { return waiting == nil ? .off : .needsApproval }
    if !enabled { return .off }
    return again == nil ? .on : .needsApproval
  }

  var reasons: [RoutineHold] {
    holds.enumerated().map { index, hold in
      let said = holdWords.flatMap { $0.indices.contains(index) ? $0[index] : nil }
      return RoutineHold(
        cause: hold.cause, words: RoutineWords.hold(hold.cause, said: said),
        end: RoutineHold.end(of: hold.cause))
    }
  }

  /// A newer version waits, and the one that was approved goes on.
  var hasChangeWaiting: Bool { waiting != nil && approvedVersion != nil }

  /// What a signature would put in force: the newest of it.
  var sheet: AutomationSheet? { waiting ?? again }

  /// Belongs to those that one signature can start together. What the owner stopped by hand is not asked for again, and one
  /// that opens something at home is signed by itself, on its own text.
  var isAsking: Bool {
    guard sheet != nil, proposal == nil, !holds.contains(where: { $0.cause == "owner" }) else {
      return false
    }
    switch state {
    case .needsApproval: return true
    case .held: return hasChangeWaiting || reasons.contains { $0.end == .approval }
    case .on: return hasChangeWaiting
    case .off: return false
    }
  }

  /// Only what was approved, and nothing that is held.
  var canStartNow: Bool { state == .on }
}

extension RoutineHold {
  private static let account = "account:"

  static func end(of cause: String) -> End {
    switch cause {
    case "owner", "budget", "restore", "failures", "mandate", "check_failed", "model", "device":
      .approval
    case "unread": .result
    case _ where cause.hasPrefix(account): .connection(String(cause.dropFirst(account.count)))
    default: .unknown
    }
  }
}
