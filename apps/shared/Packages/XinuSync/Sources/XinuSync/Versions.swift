import XinuProtocol

/// The versions of the protocol that one side speaks (R-334). Both greetings carry it.
public struct ProtocolRange: Codable, Sendable, Equatable {
  public let min: Int
  public let max: Int

  public init(min: Int, max: Int) {
    self.min = min
    self.max = max
  }

  /// What this app speaks.
  public static let own = ProtocolRange(min: 1, max: 1)

  /// Which side has to be updated, or nil when both have a version in common. A daemon that names none speaks the
  /// first.
  public func tooOld(against daemon: ProtocolRange?) -> LinkState.TooOld? {
    let daemon = daemon ?? ProtocolRange(min: 1, max: 1)
    return if max < daemon.min { .app } else if daemon.max < min { .daemon } else { nil }
  }
}

// The greetings with the range. They go when the types of lane L02 name it.

struct Greeting: Codable {
  let nonce: String
  let `protocol`: ProtocolRange
}

/// Beside `HelloAnswer` in the same body.
struct GreetingAnswer: Codable {
  let `protocol`: ProtocolRange?
}

/// The first frame of this device.
struct FirstFrame: Codable {
  let epoch: Int
  let after: Int
  let signature: String
  let `protocol`: ProtocolRange
}

extension ErrorBody {
  /// Which side has to be updated, when the refusal is about that.
  public var tooOld: LinkState.TooOld? {
    switch code.rawValue {
    case "client_too_old": .app
    case "daemon_too_old": .daemon
    default: nil
    }
  }
}
