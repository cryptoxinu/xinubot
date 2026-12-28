import Observation

/// Who has the microphone of this device now, for the sign that is there for as long as anybody has it.
@MainActor @Observable
public final class EarSign {
  public enum Ear: Int, Sendable, Comparable {
    case live, meeting, wake

    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
  }
  public static let shared = EarSign()

  public private(set) var ears: Set<Ear> = []
  /// The one that says most.
  public var first: Ear? { ears.min() }

  init() {}

  public func set(_ ear: Ear, _ isOn: Bool) {
    if isOn { ears.insert(ear) } else { ears.remove(ear) }
  }
}
