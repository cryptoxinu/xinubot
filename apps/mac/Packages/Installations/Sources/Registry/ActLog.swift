import Foundation

/// The acts that change something. `list` and `invite` do not, and stand here for the operator's own record alone.
public enum ActKind: String, Codable, Sendable, CaseIterable {
  case add, invite, stop, start, limits, place
  case placeBack = "place_back"
  case remove
}

/// One act: written before it begins, and completed after it.
public struct ActLine: Codable, Sendable, Equatable {
  public var op: String
  public var generation: Int
  public var kind: ActKind
  public var askedAt: Int
  public var appliedAt: Int?
  public var failedAt: Int?
  /// `done`, or the name of the step at which it ended.
  public var result: String?
}

public struct ActLog: Sendable {
  let paths: HostPaths
  public init(_ paths: HostPaths = .standard) { self.paths = paths }

  static func lines(_ path: String) -> [ActLine] {
    guard let bytes = FileManager.default.contents(atPath: path) else { return [] }
    return bytes.split(separator: UInt8(ascii: "\n"))
      .compactMap { try? JSONDecoder().decode(ActLine.self, from: Data($0)) }
  }
  public func all() -> [ActLine] { Self.lines(paths.acts) }

  /// `shows`: whether the installation is told, which one that is not there yet, or no longer, cannot be.
  func put(_ line: ActLine, shows: Bool, _ system: any HostSystem) throws {
    try put(line, in: paths.acts, mode: 0o600) { _ in }
    guard shows else { return }
    try put(line, in: paths.droppedActs(line.generation), mode: 0o400) {
      try system.letRead(HostedRecord.accountName(line.generation), $0)
    }
  }

  private func put(
    _ line: ActLine, in path: String, mode: Int, opens: (String) throws -> Void
  ) throws {
    var lines = Self.lines(path)
    if let n = lines.firstIndex(where: { $0.op == line.op }) {
      lines[n] = line
    } else {
      lines.append(line)
    }
    try RootFile.write(
      lines.reduce(Data()) { try $0 + json($1) }, to: path, mode: mode, opens: opens)
  }
}

/// What the helper hands to its daemon: the lines of its own installation, numbered from 1 in their order.
public struct ActsReader: Sendable {
  public struct Line: Codable, Sendable, Equatable {
    public var n: Int
    public var kind: String
    public var askedAt: Int
    public var appliedAt: Int?
  }
  let path: String
  public init(_ paths: HostPaths = .standard, generation: Int) {
    path = paths.droppedActs(generation)
  }
  /// The words of the daemon for them. The rest is nothing that the person is told.
  static let said: [ActKind: String] = [
    .stop: "stopped", .start: "started", .limits: "limits", .place: "placed",
    .placeBack: "placed", .remove: "removing",
  ]
  public func after(_ n: Int) -> [Line] {
    ActLog.lines(path).enumerated().compactMap { index, line in
      guard index + 1 > n, let kind = Self.said[line.kind] else { return nil }
      // One that failed changed nothing, and would hold up all that come after it. A removal goes on in a second run.
      guard line.failedAt == nil || line.kind == .remove else { return nil }
      return Line(n: index + 1, kind: kind, askedAt: line.askedAt, appliedAt: line.appliedAt)
    }
  }
}
