import Foundation

public enum LinkState: Sendable, Equatable {
  case live, connecting
  case noInternet
  /// There is internet, and the bot's computer cannot be reached.
  case hostSilent(Date)
  /// The host did not prove that it is the one this device was paired with. Nothing was sent.
  case notVerified
  case daemonDown
  case paused
  case revoked
  /// The two have no version of the protocol in common. What is here can still be read, Stop and Deny still go out, and
  /// everything else waits.
  case tooOld(TooOld)
  /// This device's clock is off by so many seconds.
  case clock(Int)

  /// The side that has to be updated.
  public enum TooOld: Sendable, Equatable { case app, daemon }

  /// Stop and Deny can go out.
  public var takesStop: Bool { if case .tooOld = self { true } else { isLive } }

  /// The daemon is reached and proved who it is.
  public var isLive: Bool { self == .live || self == .paused }
}
