import Darwin
import Foundation

/// One process of ours, written down when it starts, so that Stop can find it without asking anybody.
public struct ProcessRecord: Codable, Sendable, Equatable {
  public var pid: Int32
  /// Unix seconds.
  public var startedAt: Int
  /// `host`, one of `HostChild`, `browser`, `container` or `job`.
  public var role: String
  /// It leads a group of its own, which ends with it.
  public var group: Bool
  /// The microseconds after `startedAt`, and the start of the Mac it belongs to. A writer that cannot read one leaves
  /// it out.
  public var startedMicros: Int?
  public var boot: String?
  public init(
    pid: Int32, startedAt: Int, role: String, group: Bool, startedMicros: Int? = nil,
    boot: String? = nil
  ) {
    self.pid = pid
    self.startedAt = startedAt
    self.role = role
    self.group = group
    self.startedMicros = startedMicros
    self.boot = boot
  }
  init(pid: Int32, _ facts: ProcessFacts, role: String, group: Bool, boot: String?) {
    self.init(
      pid: pid, startedAt: facts.seconds, role: role, group: group, startedMicros: facts.micros,
      boot: boot)
  }
}

/// What became of the last Stop.
public enum StopMark: Sendable, Equatable {
  /// The owner stopped nothing.
  case none
  /// Everything was seen to have ended.
  case stopped
  /// Something still runs, or nobody knows. A mark that cannot be read says this too, so that a fault starts nothing.
  case incomplete
}

/// `run/` of the data folder: the records of our processes, and the mark that the owner stopped everything.
public struct RunFolder: Sendable {
  public let folder: URL
  public init(data: URL) { folder = data.appending(path: "run") }

  private static let incomplete = Data("incomplete\n".utf8)
  private var processes: URL { folder.appending(path: "processes") }
  private var markFile: URL { folder.appending(path: "stopped") }
  /// The daemon reads it before its parts begin, pauses itself, and removes it.
  private var pause: URL { folder.appending(path: "start-paused") }

  private func make(_ folder: URL) throws {
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  }

  /// Whole or not at all, and for this account only: the daemon does not start beside a file that others may read.
  private func write(_ data: Data, to file: URL) throws {
    let new = folder.appending(path: ".\(UUID().uuidString)")
    let path = new.path(percentEncoded: false)
    guard
      FileManager.default.createFile(
        atPath: path, contents: data, attributes: [.posixPermissions: 0o600]),
      rename(path, file.path(percentEncoded: false)) == 0
    else {
      try? FileManager.default.removeItem(at: new)
      throw CocoaError(.fileWriteUnknown)
    }
  }

  private static func isMissing(_ file: URL) -> Bool {
    var info = stat()
    return lstat(file.path(percentEncoded: false), &info) != 0 && errno == ENOENT
  }

  /// The file of the lock of the one that writes here, made as the daemon makes it.
  func lockFile() throws -> String {
    try make(folder)
    let path = folder.appending(path: "writer.lock").path(percentEncoded: false)
    let file = open(path, O_WRONLY | O_CREAT | O_CLOEXEC, 0o600)
    guard file >= 0 else { throw CocoaError(.fileWriteUnknown) }
    close(file)
    return path
  }

  public var mark: StopMark {
    if Self.isMissing(markFile) { return .none }
    return (try? Data(contentsOf: markFile))?.isEmpty == true ? .stopped : .incomplete
  }
  public var isStopped: Bool { mark != .none }

  /// `incomplete` from the moment a Stop begins, and `stopped` only once everything was seen to have ended.
  public func markStopped(_ mark: StopMark = .stopped) throws {
    try make(folder)
    try write(mark == .stopped ? Data() : Self.incomplete, to: markFile)
  }
  /// The owner starts it again. It comes back paused (rule 20), so that comes first.
  public func clearStopped() throws {
    guard isStopped else { return }
    try write(Data(), to: pause)
    try FileManager.default.removeItem(at: markFile)
  }

  public func add(_ record: ProcessRecord) throws {
    try make(folder)
    try make(processes)
    let file = processes.appending(path: "\(record.pid).json")
    try write(JSONEncoder().encode(record), to: file)
  }
  /// Writes down a program that was just started. Nil when Stop would not find it, and then it may not run.
  func add(_ child: HostChild, _ process: any RunningDaemon, _ table: any ProcessTable)
    -> ProcessRecord?
  {
    guard case .there(let facts) = table.look(process.pid) else { return nil }
    let record = ProcessRecord(
      pid: process.pid, facts, role: child.rawValue, group: true, boot: table.boot())
    return (try? add(record)) == nil ? nil : record
  }
  /// False when it is still there. Whoever says that everything ended has to look at the answer.
  @discardableResult
  public func remove(pid: Int32) -> Bool {
    unlink(processes.appending(path: "\(pid).json").path(percentEncoded: false)) == 0
      || errno == ENOENT
  }

  public struct Records: Sendable, Equatable {
    public var all: [ProcessRecord] = []
    /// False when the folder or a file in it could not be read.
    public var isWhole = true
  }

  public func records() -> Records {
    let files: [URL]
    do {
      files = try FileManager.default.contentsOfDirectory(
        at: processes, includingPropertiesForKeys: nil)
    } catch {
      return Records(isWhole: Self.isMissing(processes))
    }
    var found = Records()
    for file in files where file.pathExtension == "json" {
      if let data = try? Data(contentsOf: file),
        let record = try? JSONDecoder().decode(ProcessRecord.self, from: data)
      {
        found.all.append(record)
      } else if !Self.isMissing(file) {
        found.isWhole = false
      }
    }
    return found
  }
}
