import ActivityKit
import Foundation
import XinuProtocol

/// A run that the owner follows outside the app. What stands in the attributes is set on the phone and never travels.
/// Only the state comes with a push: a code and numbers (rule 46).
public struct TaskActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    /// The state of the run as the protocol names it.
    public var state: String
    public var stepsDone: Int
    public var stepsTotal: Int?
    public var asOf: Date

    public init(state: String, stepsDone: Int, stepsTotal: Int? = nil, asOf: Date) {
      self.state = state
      self.stepsDone = stepsDone
      self.stepsTotal = stepsTotal
      self.asOf = asOf
    }
  }

  public let runId: String
  public let threadId: String
  public let title: String

  public init(runId: String, threadId: String, title: String) {
    self.runId = runId
    self.threadId = threadId
    self.title = title
  }

  /// After so long without a push the system calls it old.
  public static let stale: TimeInterval = 15 * 60
}

extension TaskActivityAttributes.ContentState {
  /// No word here says what the work is about.
  public var words: LocalizedStringResource {
    switch RunState(rawValue: state) {
    case .queued: "Starts soon"
    case .running: "At work"
    case .needsOwner: "Needs you"
    case .succeeded, .nothingToDo: "Done"
    case .cancelled: "Stopped"
    case .failed, .outcomeUnknown, .outOfBudget, .unknown: "Open the app to see how it went"
    }
  }

  public var symbol: String {
    switch RunState(rawValue: state) {
    case .queued, .running: "ellipsis"
    case .needsOwner: "hand.raised"
    case .succeeded, .nothingToDo: "checkmark"
    case .cancelled: "stop"
    case .failed, .outcomeUnknown, .outOfBudget, .unknown: "exclamationmark"
    }
  }
}
