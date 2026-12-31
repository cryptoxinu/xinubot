import Foundation

#if canImport(Darwin)
  import Darwin
#else
  import Glibc
#endif

/// What a hosted installation tells the operator, and all of it (R-247). It is written by its own helper.
public struct InstallationStatus: Codable, Sendable, Equatable {
  public struct Ready: Codable, Sendable, Equatable {
    public var version: String
    public var digest: String
    public init(version: String, digest: String) {
      self.version = version
      self.digest = digest
    }
  }
  public struct Retire: Codable, Sendable, Equatable {
    public enum Choice: String, Codable, Sendable { case copy, discard }
    public var choice: Choice
    public var set: String?
    public init(choice: Choice, set: String? = nil) {
      self.choice = choice
      self.set = set
    }
  }
  public var v = 1
  public var at: Int
  public var state: String
  public var appVersion: String
  /// Nil until the daemon has said it.
  public var installId: String?
  public var daemonKeyHash: String
  public var linkId: String?
  public var startedAt: Int
  public var carriedAt: Int?
  public var actsWritten: Int
  /// Only the report of a checked approval sets this time. A heartbeat cannot extend it.
  public var proofAt: Int?
  public var proofCommit: String?
  public var ready: Ready?
  public var retire: Retire?
  public var restoredFrom: String?
  /// Nobody has joined yet: no device was ever enrolled and there is no thread.
  public var fresh: Bool?

  public init(
    at: Int, state: InstallationState, appVersion: String, installId: String?,
    daemonKeyHash: String, linkId: String?, startedAt: Int, actsWritten: Int
  ) {
    self.at = at
    self.state = state.rawValue
    self.appVersion = appVersion
    self.installId = installId
    self.daemonKeyHash = daemonKeyHash
    self.linkId = linkId
    self.startedAt = startedAt
    self.actsWritten = actsWritten
  }
}

/// The list of states. `fault:` names a part of the health from the list below and nothing else.
public struct InstallationState: Sendable, Equatable, RawRepresentable {
  static let words: Set = [
    "running", "starting", "stopped", "locked", "waiting", "retiring", "needs_operator",
  ]
  static let parts: Set = [
    "backup", "daemon", "disk", "engine", "gateway", "helper", "link", "posture", "registry",
    "store", "volume",
  ]
  public let rawValue: String
  public init?(rawValue: String) {
    let isFault = rawValue.hasPrefix("fault:") && Self.parts.contains(String(rawValue.dropFirst(6)))
    guard Self.words.contains(rawValue) || isFault else { return nil }
    self.rawValue = rawValue
  }
  private init(_ word: String) { rawValue = word }
  public static let running = Self("running")
  public static let starting = Self("starting")
  public static let stopped = Self("stopped")
  public static let locked = Self("locked")
  public static let waiting = Self("waiting")
  public static let retiring = Self("retiring")
  public static let needsOperator = Self("needs_operator")
  /// A part that is not on the list is one of the helper's.
  public static func fault(_ part: String) -> Self {
    Self(rawValue: "fault:\(part)") ?? Self("fault:helper")
  }
}

/// The same file as the operator's command sees it: written by somebody else, so each value is one of a list, a
/// well-formed time, version, digest or id, or it is nothing at all (SEC-276).
public struct SeenStatus: Sendable, Equatable {
  public static let freshMs = 10 * 60 * 1000
  static let most = 64
  static let mostBytes = 16 * 1024

  public var at: Int?
  public var state: InstallationState?
  public var appVersion: String?
  public var installId: String?
  public var daemonKeyHash: String?
  public var linkId: String?
  public var startedAt: Int?
  public var carriedAt: Int?
  public var proofAt: Int?
  public var proofCommit: String?
  public var ready: InstallationStatus.Ready?
  public var retire: InstallationStatus.Retire?
  public var restoredFrom: String?
  public var fresh = false

  public init() {}

  /// Nil when there is no file, or one that is no file of ours: a link, a pipe, or too large.
  public init?(path: String, now: Int) {
    guard let bytes = Self.read(path) else { return nil }
    self.init(bytes: bytes, now: now)
  }

  /// Opened first and looked at then, as its account can put another thing in its place at any moment. It never waits: a pipe
  /// that nobody writes to would hold up the operator's command for good.
  private static func read(_ path: String) -> Data? {
    let file = open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
    guard file >= 0 else { return nil }
    let handle = FileHandle(fileDescriptor: file, closeOnDealloc: true)
    var facts = stat()
    guard fstat(file, &facts) == 0, facts.st_mode & S_IFMT == S_IFREG,
      let bytes = try? handle.read(upToCount: mostBytes + 1), bytes.count <= mostBytes
    else { return nil }
    return bytes
  }

  public init(bytes: Data, now: Int) {
    guard let all = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { return }
    let text = { (key: String) -> String? in
      guard let value = all[key] as? String, value.utf8.count <= Self.most else { return nil }
      return value
    }
    let time = { (key: String) in Self.time(all[key], now: now) }
    at = time("at")
    state = text("state").flatMap(InstallationState.init(rawValue:))
    appVersion = text("appVersion").flatMap(Self.version)
    installId = text("installId").flatMap(Self.id)
    daemonKeyHash = text("daemonKeyHash").flatMap(Self.hash)
    linkId = text("linkId").flatMap(Self.hash)
    startedAt = time("startedAt")
    carriedAt = time("carriedAt")
    restoredFrom = text("restoredFrom").flatMap(Self.id)
    // Whatever is not plainly yes is no: with an owner there, more is asked.
    fresh = all["fresh"] as? Bool == true
    if let ready = all["ready"] as? [String: Any],
      let version = (ready["version"] as? String).flatMap(Self.version),
      let digest = (ready["digest"] as? String).flatMap(Self.hash)
    {
      self.ready = .init(version: version, digest: digest)
      proofAt = time("proofAt")
      proofCommit = text("proofCommit").flatMap { Self.matches($0, "[0-9a-f]{40}") }
    }
    if let retire = all["retire"] as? [String: Any],
      let choice = (retire["choice"] as? String).flatMap(
        InstallationStatus.Retire.Choice.init(rawValue:))
    {
      let set = (retire["set"] as? String).flatMap(Self.set)
      // "I have my copy" without the copy is no word that a removal may go by.
      if choice == .discard || set != nil { self.retire = .init(choice: choice, set: set) }
    }
  }

  /// An old file says nothing of the present.
  public func isFresh(_ now: Int) -> Bool {
    guard let at else { return false }
    return now - at <= Self.freshMs
  }

  /// Not of the future: a clock that is a minute off is no reason to doubt it.
  static func time(_ value: Any?, now: Int) -> Int? {
    guard let number = value as? Int, number >= 1_600_000_000_000, number <= now + 60_000 else {
      return nil
    }
    return number
  }
  static func version(_ text: String) -> String? {
    matches(text, #"[0-9]{1,4}(\.[0-9]{1,4}){1,3}(-(alpha|beta|rc)\.[0-9]{1,3})?"#)
  }
  /// SHA-256 as hex, or 32 bytes as base64url.
  static func hash(_ text: String) -> String? { matches(text, "[0-9a-f]{64}|[A-Za-z0-9_-]{43}") }
  static func id(_ text: String) -> String? {
    matches(text, "[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
  }
  static func set(_ text: String) -> String? { matches(text, "[0-9A-Za-z_-]{8,64}") }
  private static func matches(_ text: String, _ pattern: String) -> String? {
    text.range(of: "^(\(pattern))$", options: .regularExpression) == nil ? nil : text
  }
}

/// Writes it at each change of the state and every five minutes.
public struct StatusWriter: Sendable {
  public static let everyMs = 5 * 60 * 1000
  let path: String
  public init(_ paths: HostPaths = .standard, generation: Int) { path = paths.status(generation) }
  public func write(_ status: InstallationStatus) throws {
    try RootFile.write(json(status), to: path, mode: 0o644)
  }
}
