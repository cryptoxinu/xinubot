import Foundation

/// How far an attempt to start the guest is. `ready`: somebody is signed in inside, the desktop stands and the relay has
/// answered once. A hello alone is no desktop: it comes before anybody is signed in.
public enum Stage: String, Codable, Sendable {
  case started, hello, desktop, ready, off, failed
}

/// From Xinu Host to `xinu-vm`, one JSON object a line.
public enum Order: Codable, Equatable, Sendable {
  /// `folder`: where the guest's files lie. `way`: the socket of the daemon's proxy, which Xinu Host knows by itself, so
  /// that no message of the daemon names a place. `kit`: the read-only disk with the helper. `attempt` comes back with
  /// everything that is said about this start.
  case start(
    attempt: Int, folder: String, size: GuestSize, way: String, proxy: ProxyCredential, kit: String?
  )
  case stop(attempt: Int)
  case pause(attempt: Int)
  /// The relay is closed and the processors stand still, and it stays like that (R-586, point 3).
  case rest(attempt: Int)
  /// Processors on, then the clock, then a new relay with this credential. Without one the guest gets no way out: macOS
  /// inside does its housekeeping.
  case wake(attempt: Int, proxy: ProxyCredential?)
  /// Asks Apple which macOS a guest would get, and starts nothing.
  case look
  /// Makes the guest in `folder`, from Apple's image to the copy `setup` (L60, rules 4 and 6). A `stop` or a `pause` ends it,
  /// and then Xinu Host takes away what there is of it. `diskBytes`: the length of its disk, for good.
  case make(
    attempt: Int, folder: String, size: GuestSize, diskBytes: Int, kit: String, login: GuestLogin)
  /// For the view and the one folder. `number` comes back with the answer.
  case desk(attempt: Int, number: Int, ask: DeskAsk)
  /// The last picture of this capture was taken, so the next one may come.
  case shown(attempt: Int, look: Int)

  /// Whether this needs a window, and with it a program that is an app.
  public var needsWindow: Bool {
    switch self {
    case .make, .desk(_, _, .show), .desk(_, _, .touch), .desk(_, _, .bot): true
    default: false
    }
  }
}

/// From `xinu-vm` to Xinu Host, one JSON object a line.
public enum Report: Codable, Equatable, Sendable {
  /// `os`, `helper` and `inside` are the guest's own word.
  case stage(
    attempt: Int, stage: Stage, os: String?, helper: String?, isResting: Bool, inside: Inside?)
  /// Rest, wake and pause share one ordered stream, numbered from one on both ends.
  case completed(attempt: Int, number: Int)
  case refused(attempt: Int, shares: [ShareKind], words: String)
  /// The answer to `look`. Nil: nobody could say.
  case image(os: String?)
  /// `percent` where there is something to count.
  case making(attempt: Int, step: MakingStep, percent: Int?)
  /// The guest stands, is off, and its copy `setup` is taken.
  case made(attempt: Int, os: String)
  case notMade(attempt: Int, fault: MakingFault)
  case answered(attempt: Int, number: Int, answer: DeskAnswer)
  /// The next one of the same capture comes only after `shown`.
  case picture(attempt: Int, picture: ScreenPicture)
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

/// A line to the guest's helper: one of the five.
public struct HostWord: Codable, Equatable, Sendable {
  /// The right time in UTC milliseconds. The helper sets the clock of the guest and answers with its word.
  public var now: Int?
  /// The way out is open. The helper asks for `ProbePage` through its own port, until it is answered.
  public var way: Bool?
  /// Shut down in order.
  public var stop: Bool?
  /// The version of the helper on the read-only disk, when it is another than the one that runs.
  public var kit: String?
  /// A `DeskValue` for `LinkPort.desk`, and another one for each connection and after each wake. A helper that serves that
  /// port says it back here once it listens there, and shows it first on each connection there.
  public var desk: String?
  /// Only a request to work in this guest needs the second account.
  public var work: Bool?

  public init(
    now: Int? = nil, way: Bool? = nil, stop: Bool? = nil, kit: String? = nil, desk: String? = nil,
    work: Bool? = nil
  ) {
    self.now = now
    self.way = way
    self.stop = stop
    self.kit = kit
    self.desk = desk
    self.work = work
  }
}

/// A line of the guest's helper. Whatever owns the guest can write it, so it is only ever read as these eight things.
public struct GuestWord: Codable, Equatable, Sendable {
  public static let longest = 1024
  /// A larger number loses digits on its way through JavaScript, and near the end of 64 bits a sum with it ends the program.
  static let latest = 1 << 53

  public var helper: String
  public var os: String
  public var isSignedIn: Bool
  public var hasDesktop: Bool
  /// Its clock as it wrote this, in UTC milliseconds.
  public var now: Int
  /// A helper that does not say it yet leaves it out.
  public var inside: Inside?
  /// It listens at `LinkPort.desk` and will show this value there: the last one of the host. One that does not leaves it out,
  /// and then nobody connects to that port, whoever listens there.
  public var desk: String?
  /// The same of the helper of the account for work, at `LinkPort.work`: the `WorkValue` of the last value of the host.
  public var work: String?

  enum CodingKeys: String, CodingKey {
    case helper, os, now, inside, desk, work
    case isSignedIn = "signed_in"
    case hasDesktop = "desktop"
  }

  /// Nil for anything that is not such a line.
  public init?(line: Data) {
    guard line.count <= Self.longest,
      let word = try? JSONDecoder().decode(GuestWord.self, from: line),
      Self.isVersion(word.helper), Self.isVersion(word.os), (0...Self.latest).contains(word.now),
      word.inside?.isPossible ?? true, word.desk.map(DeskValue.isOne) ?? true,
      word.work.map(DeskValue.isOne) ?? true
    else { return nil }
    self = word
  }

  public init(
    helper: String, os: String, isSignedIn: Bool, hasDesktop: Bool, now: Int,
    inside: Inside? = nil, desk: String? = nil, work: String? = nil
  ) {
    self.helper = helper
    self.os = os
    self.isSignedIn = isSignedIn
    self.hasDesktop = hasDesktop
    self.now = now
    self.inside = inside
    self.desk = desk
    self.work = work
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
  /// The version of the helper on the read-only disk of this start. Nil: there is no such disk.
  public let kit: String?
  public var word: GuestWord?
  public var hasRelayAnswered = false
  public private(set) var isResting = false

  public init(attempt: Int, kit: String? = nil) {
    self.attempt = attempt
    self.kit = kit
  }

  /// The helper that speaks is the one of this build. An older one is told to take the other from the disk, and a guest in
  /// which that does not work is never ready.
  public var hasRightHelper: Bool { word.map { $0.helper == (kit ?? HelperKit.version) } ?? false }

  public var stage: Stage {
    guard let word else { return .started }
    guard hasRightHelper, word.isSignedIn, word.hasDesktop else { return .hello }
    return hasRelayAnswered ? .ready : .desktop
  }

  /// The processors stand still. How far it was stays known.
  public mutating func rested() { isResting = true }

  public mutating func woke() {
    isResting = false
    forget()
  }

  /// After a rest, and once its helper has gone, nothing is known any more: a helper has to speak again, and the relay to
  /// answer it.
  public mutating func forget() {
    word = nil
    hasRelayAnswered = false
  }

  public var report: Report {
    .stage(
      attempt: attempt, stage: stage, os: word?.os, helper: word?.helper, isResting: isResting,
      inside: word?.inside)
  }
}
