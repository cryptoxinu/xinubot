/// How it stands with the way to this Mac from outside. Whether a phone gets through, only the phone can say.
public enum LinkHealth: Sendable, Equatable {
  /// The daemon has not said yet who may call.
  case waiting
  case starting
  /// A relay leads here.
  case on
  /// It runs, and no relay answers.
  case noRelay
  /// It fell too often and is started once a minute.
  case down
  /// It cannot be started: the Keychain is locked, or a file of the app is not as it was signed.
  case blocked
  /// The owner cut this Mac off here.
  case isolated
  /// The daemon could not open its side of the way, and says why.
  case off(String)

  public var sentence: String {
    switch self {
    case .waiting: "Your devices can reach this Mac once Xinu Bot runs."
    case .starting: "The connection for your devices is being set up."
    case .on:
      "This Mac can be reached from anywhere. That a phone gets through shows once one is paired."
    case .noRelay:
      "No relay can be reached from this Mac now, so your devices find it only where a direct way "
        + "leads here, as at home. It keeps trying."
    case .down:
      "The program that connects your devices ended several times. It is started again every "
        + "minute. Xinu Bot goes on meanwhile."
    case .blocked:
      "The program that connects your devices cannot be started. It is tried again every minute. "
        + "If this stays after you unlocked the Mac, install Xinu Bot again."
    case .isolated:
      "This Mac is isolated. No device reaches it, until you choose Connect Again in the menu of Xinu Host."
    case .off(let why): why
    }
  }

  var row: HealthRow {
    switch self {
    case .waiting: .init("address", "waiting", sentence, .notice)
    case .starting: .init("address", "starting", sentence, .notice)
    case .on: .init("address", "ok", sentence, .fine)
    case .noRelay: .init("address", "no_relay", sentence, .fault)
    case .down: .init("address", "down", sentence, .fault)
    case .blocked: .init("address", "blocked", sentence, .fault)
    case .isolated: .init("address", "isolated", sentence, .notice)
    case .off: .init("address", "off", sentence, .fault)
    }
  }
}
