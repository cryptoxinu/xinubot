import Foundation

/// How short the host is, as the warden says it (R-246).
public enum HostLevel: String, Codable, Sendable, Comparable {
  case green, amber, red
  private var rank: Int { self == .green ? 0 : self == .amber ? 1 : 2 }
  public static func < (a: Self, b: Self) -> Bool { a.rank < b.rank }
}

struct LevelFile: Codable, Equatable {
  var level: HostLevel
  var at: Int
  /// The account was stopped over its budget, and its app starts nothing before this.
  var restsUntil: Int?
}

/// What the helper of a hosted installation reads. A level that nobody can read is the worst one.
public struct LevelReader: Sendable {
  /// The warden writes it anew each minute.
  static let freshMs = 3 * 60 * 1000
  let path: String
  public init(_ paths: HostPaths = .standard, generation: Int) { path = paths.level(generation) }
  public func read(now: Int) -> HostLevel { file(now)?.level ?? .red }
  /// Nil when it may start.
  public func restsUntil(now: Int) -> Int? {
    guard let until = file(now)?.restsUntil, until > now, until <= now + Figures.calmMs else {
      return nil
    }
    return until
  }
  private func file(_ now: Int) -> LevelFile? {
    guard let bytes = FileManager.default.contents(atPath: path), bytes.count <= 4096,
      let file = try? JSONDecoder().decode(LevelFile.self, from: bytes),
      now - file.at <= Self.freshMs, file.at <= now + 60_000
    else { return nil }
    return file
  }
}

/// `host.json`: all that the operator's own installation learns of the host. It names nobody.
public struct HostNotice: Codable, Sendable, Equatable {
  public var at: Int
  public var level: HostLevel
  public var shortDays: [String]
  /// A guest may begin: nobody else is at work here, and there is room for it beside what is kept for them.
  public var guestMayRun: Bool
  /// Somebody else is at work here, or was a moment ago: a guest that runs goes.
  public var inUse: Bool
  static let freshMs = 2 * 60 * 1000

  /// Nil on a host that never carried anybody else's: then nothing here holds anything up.
  public static func read(_ paths: HostPaths = .standard, now: Int) -> HostNotice? {
    guard let bytes = FileManager.default.contents(atPath: paths.host), bytes.count <= 16 * 1024,
      var file = try? JSONDecoder().decode(HostNotice.self, from: bytes)
    else { return FileManager.default.fileExists(atPath: paths.host) ? .unknown : nil }
    if now - file.at > freshMs || file.at > now + 60_000 {
      (file.guestMayRun, file.inUse) = (false, true)
    }
    return file
  }
  static let unknown = HostNotice(
    at: 0, level: .red, shortDays: [], guestMayRun: false, inUse: true)
}
