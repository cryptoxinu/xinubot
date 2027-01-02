import ActivityKit
import Foundation
import XinuProtocol

/// A run that the owner follows outside the app. Its title is not here: the island is open to anybody on a locked phone
/// too. Only the state comes with a push: a code and numbers (rule 46). Of a call it is said whom it is with, as on the
/// screen of any telephone, and nothing of what is said in it (R-697).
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
  /// Both only of a call. The phone knows them when it begins to follow, and no push brings them.
  public let callId: String?
  public let who: String?

  public init(runId: String, threadId: String, callId: String? = nil, who: String? = nil) {
    self.runId = runId
    self.threadId = threadId
    self.callId = callId
    self.who = who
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

  /// Of a call. "They want you": the other side waits for the owner now.
  public var callWords: LocalizedStringResource {
    switch RunState(rawValue: state) {
    case .queued, .running: "Your bot is on the phone"
    case .needsOwner: "They want to speak with you"
    default: "The call is over"
    }
  }

  /// Nobody can be put on the line any more once it is over.
  public var goesOn: Bool {
    switch RunState(rawValue: state) {
    case .queued, .running, .needsOwner: true
    default: false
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
