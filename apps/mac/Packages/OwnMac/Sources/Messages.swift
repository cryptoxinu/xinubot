import Foundation

/// How far an attempt to start the guest is. `ready`: somebody is signed in inside, the desktop stands and the relay has
/// answered once. A hello alone is no desktop: it comes before anybody is signed in.
public enum Stage: String, Codable, Sendable {
  case started, hello, desktop, ready, off, failed
}

/// From Xinu Host to `xinu-vm`, one JSON object a line.
public enum Order: Codable, Equatable, Sendable {
  /// `folder`: where the guest's files lie. `way`: the socket of the daemon's proxy, which Xinu Host knows by itself, so
  /// that no message of the daemon names a place. `attempt` comes back with everything that is said about this start.
  case start(attempt: Int, folder: String, size: GuestSize, way: String, proxy: ProxyCredential)
  case stop(attempt: Int)
  case pause(attempt: Int)
}

/// From `xinu-vm` to Xinu Host, one JSON object a line.
public enum Report: Codable, Equatable, Sendable {
  /// `os` and `helper` are the guest's own word on its versions.
  case stage(attempt: Int, stage: Stage, os: String?, helper: String?)
  case refused(attempt: Int, shares: [ShareKind], words: String)
}

/// A line of the guest's helper. Whatever owns the guest can write it, so it is only ever read as these four things.
public struct GuestWord: Codable, Equatable, Sendable {
  static let longest = 1024

  public var helper: String
  public var os: String
  public var isSignedIn: Bool
  public var hasDesktop: Bool

  enum CodingKeys: String, CodingKey {
    case helper, os
    case isSignedIn = "signed_in"
    case hasDesktop = "desktop"
  }

  /// Nil for anything that is not such a line.
  public init?(line: Data) {
    guard line.count <= Self.longest,
      let word = try? JSONDecoder().decode(GuestWord.self, from: line),
      Self.isVersion(word.helper), Self.isVersion(word.os)
    else { return nil }
    self = word
  }

  init(helper: String, os: String, isSignedIn: Bool, hasDesktop: Bool) {
    self.helper = helper
    self.os = os
    self.isSignedIn = isSignedIn
    self.hasDesktop = hasDesktop
  }

  private static func isVersion(_ text: String) -> Bool {
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    return (1...3).contains(parts.count)
      && parts.allSatisfy { part in
        (1...6).contains(part.utf8.count) && part.utf8.allSatisfy { (48...57).contains($0) }
      }
  }
}

/// What is known of one attempt while it runs.
public struct Progress: Equatable, Sendable {
  public let attempt: Int
  public var word: GuestWord?
  public var hasRelayAnswered = false

  public init(attempt: Int) { self.attempt = attempt }

  public var stage: Stage {
    guard let word else { return .started }
    guard word.isSignedIn, word.hasDesktop else { return .hello }
    return hasRelayAnswered ? .ready : .desktop
  }

  public var report: Report {
    .stage(attempt: attempt, stage: stage, os: word?.os, helper: word?.helper)
  }
}
