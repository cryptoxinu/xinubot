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
  /// The relay is closed and the processors stand still, and it stays like that (R-586, point 3).
  case rest(attempt: Int)
  /// Processors on, then the clock, then a new relay with this credential. Without one the guest gets no way out: macOS
  /// inside does its housekeeping.
  case wake(attempt: Int, proxy: ProxyCredential?)
}

/// From `xinu-vm` to Xinu Host, one JSON object a line.
public enum Report: Codable, Equatable, Sendable {
  /// `os`, `helper` and `inside` are the guest's own word.
  case stage(
    attempt: Int, stage: Stage, os: String?, helper: String?, isResting: Bool, inside: Inside?)
  case refused(attempt: Int, shares: [ShareKind], words: String)
}

/// How the guest is doing (R-586, point 16). Numbers in bytes.
public struct Inside: Codable, Equatable, Sendable {
  public enum Level: String, Codable, Sendable { case normal, warn, critical }

  public var level: Level
  public var swap: Int
  public var diskFree: Int

  enum CodingKeys: String, CodingKey {
    case level, swap
    case diskFree = "disk_free"
  }

  public init(level: Level, swap: Int, diskFree: Int) {
    self.level = level
    self.swap = swap
    self.diskFree = diskFree
  }

  /// More than any disk of a guest holds is no size, and a number that JavaScript cannot hold goes no further.
  var isPossible: Bool { [swap, diskFree].allSatisfy { (0...(1 << 50)).contains($0) } }
}

/// A line to the guest's helper: one of the three.
public struct HostWord: Codable, Equatable, Sendable {
  /// The right time in UTC milliseconds. The helper sets the clock of the guest and answers with its word.
  public var now: Int?
  /// The way out is open. The helper asks for a page of the proxy itself, once, through its own port.
  public var way: Bool?
  /// Shut down in order.
  public var stop: Bool?

  public init(now: Int? = nil, way: Bool? = nil, stop: Bool? = nil) {
    self.now = now
    self.way = way
    self.stop = stop
  }
}

/// A line of the guest's helper. Whatever owns the guest can write it, so it is only ever read as these six things.
public struct GuestWord: Codable, Equatable, Sendable {
  public static let longest = 1024

  public var helper: String
  public var os: String
  public var isSignedIn: Bool
  public var hasDesktop: Bool
  /// Its clock as it wrote this, in UTC milliseconds.
  public var now: Int
  /// A helper that does not say it yet leaves it out.
  public var inside: Inside?

  enum CodingKeys: String, CodingKey {
    case helper, os, now, inside
    case isSignedIn = "signed_in"
    case hasDesktop = "desktop"
  }

  /// Nil for anything that is not such a line.
  public init?(line: Data) {
    guard line.count <= Self.longest,
      let word = try? JSONDecoder().decode(GuestWord.self, from: line),
      Self.isVersion(word.helper), Self.isVersion(word.os), word.inside?.isPossible ?? true
    else { return nil }
    self = word
  }

  public init(
    helper: String, os: String, isSignedIn: Bool, hasDesktop: Bool, now: Int,
    inside: Inside? = nil
  ) {
    self.helper = helper
    self.os = os
    self.isSignedIn = isSignedIn
    self.hasDesktop = hasDesktop
    self.now = now
    self.inside = inside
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
public struct GuestProgress: Equatable, Sendable {
  public let attempt: Int
  public var word: GuestWord?
  public var hasRelayAnswered = false
  public private(set) var isResting = false

  public init(attempt: Int) { self.attempt = attempt }

  public var stage: Stage {
    guard let word else { return .started }
    guard word.isSignedIn, word.hasDesktop else { return .hello }
    return hasRelayAnswered ? .ready : .desktop
  }

  /// The processors stand still. How far it was stays known.
  public mutating func rested() { isResting = true }

  /// What was true before the rest is not known any more: its helper has to speak again, and the new relay to answer.
  public mutating func woke() {
    isResting = false
    word = nil
    hasRelayAnswered = false
  }

  public var report: Report {
    .stage(
      attempt: attempt, stage: stage, os: word?.os, helper: word?.helper, isResting: isResting,
      inside: word?.inside)
  }
}
