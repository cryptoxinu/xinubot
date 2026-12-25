import Foundation

public enum LinkState: Sendable, Equatable {
  case live, connecting
  case noInternet
  /// The network has a page on which its guests sign in first.
  case signInPage
  /// There is internet, and nothing on the way to the bot's computer answers.
  case unreachable
  /// The way answers, and the bot's computer has not since then.
  case hostSilent(Date)
  /// The bot's computer has this device no longer on its list, without the signed word that it was revoked. That is so
  /// after a restore. Nothing here is lost, and pairing again helps.
  case notListed
  /// The host did not prove that it is the one this device was paired with. Nothing was sent.
  case notVerified
  case daemonDown
  case paused
  case revoked
  /// The two have no version of the protocol in common. What is here can still be read and everything else waits. Stop
  /// and Deny still go out, but only to a host that signed what it said.
  case tooOld(TooOld, isProven: Bool = true)
  /// This device's clock is off by so many seconds.
  case clock(Int)

  /// The side that has to be updated.
  public enum TooOld: Sendable, Equatable { case app, daemon }

  /// Stop and Deny can go out.
  public var takesStop: Bool {
    if case .tooOld(_, let isProven) = self { isProven } else { isLive }
  }

  /// The daemon is reached and proved who it is.
  public var isLive: Bool { self == .live || self == .paused }
}
