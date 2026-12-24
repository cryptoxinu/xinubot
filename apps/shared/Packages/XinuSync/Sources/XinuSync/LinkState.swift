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
  /// This device's clock is off by so many seconds.
  case clock(Int)

  /// The daemon is reached and proved who it is.
  public var isLive: Bool { self == .live || self == .paused }
}
