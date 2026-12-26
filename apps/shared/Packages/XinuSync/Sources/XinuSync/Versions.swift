import XinuProtocol

extension ProtocolRange {
  /// The versions of the protocol that this app speaks (R-334).
  public static let own = ProtocolRange(min: 1, max: 1)

  /// Which side has to be updated, or nil when both have a version in common.
  public func tooOld(against daemon: ProtocolRange) -> LinkState.TooOld? {
    if max < daemon.min { .app } else if daemon.max < min { .daemon } else { nil }
  }
}

extension StreamPresence {
  /// Goes up when `KitView` draws a kind of block that it could not draw before. The greeting itself keeps its form for
  /// good, so the number goes with the first word after it.
  static let ownKit = 1
}

extension HelloAnswer {
  /// The daemon's word counts too: it may know of a reason that the numbers do not show.
  var tooOld: LinkState.TooOld? {
    if let side = ProtocolRange.own.tooOld(against: self.protocol) { return side }
    return refused.map { $0 == .daemonTooOld ? .daemon : .app }
  }
}

extension ErrorBody {
  /// The daemon answers only what an unfinished update needs.
  var isWaitingForUpdate: Bool {
    code == .conflict && details?["reason"] == .string("update_waits")
  }

  /// Which side has to be updated, when the refusal is about that.
  public var tooOld: LinkState.TooOld? {
    switch code {
    case .clientTooOld: .app
    case .daemonTooOld: .daemon
    default: nil
    }
  }
}
