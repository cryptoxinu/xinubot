import Observation

/// Who has the microphone of this device now, for the sign that is there for as long as anybody has it.
@MainActor @Observable
public final class EarSign {
  public enum Ear: Int, Sendable, Comparable {
    case live, meeting
    /// Somebody said the name of a bot.
    case called
    case wake

    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
  }
  public static let shared = EarSign()

  public private(set) var ears: Set<Ear> = []
  /// One message is being spoken, or an answer is read aloud. That has its own signs beside the field.
  public internal(set) var isTalking = false
  /// The one that says most.
  public var first: Ear? { ears.min() }

  init() {}

  public func set(_ ear: Ear, _ isOn: Bool) {
    if isOn { ears.insert(ear) } else { ears.remove(ear) }
  }
}
