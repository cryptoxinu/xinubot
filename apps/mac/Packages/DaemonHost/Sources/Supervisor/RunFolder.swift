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

/// Why a process of ours could not be written down. Stop would not find it, so it may not run.
public struct Unrecorded: Error, Equatable {
  /// What the system answered. Nil when it does not say which process it is, or when the reason is none of the system's.
  let code: Int32?
  let said: String
  static let unseen = Unrecorded(code: nil, said: "it does not say when the program began")

  init(code: Int32) { self.init(code: code, said: "\(String(cString: strerror(code))) (\(code))") }
  private init(code: Int32?, said: String) {
    self.code = code
    self.said = said
  }
  /// Foundation carries the answer of the system inside of its own error.
  init(_ error: any Error) {
    let all = sequence(first: error as NSError) { $0.userInfo[NSUnderlyingErrorKey] as? NSError }
    if let one = all.first(where: { $0.domain == NSPOSIXErrorDomain }) {
      self.init(code: Int32(clamping: one.code))
    } else {
      self.init(code: nil, said: error.localizedDescription)
    }
  }

  var isFull: Bool { code == ENOSPC }
  var sentence: String {
    "Xinu Host could not write down what it runs, which Stop needs. "
      + "So Xinu Bot was not started. This Mac says: \(said)."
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
    let end = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
    guard end >= 0 else { throw Self.failure() }
    do {
      defer { close(end) }
      try data.withUnsafeBytes { all in
        var sent = 0
        while sent < all.count {
          let count = Darwin.write(end, all.baseAddress! + sent, all.count - sent)
          if count < 0 && errno == EINTR { continue }
          guard count > 0 else { throw Self.failure() }
          sent += count
        }
      }
      guard rename(path, file.path(percentEncoded: false)) == 0 else { throw Self.failure() }
    } catch {
      unlink(path)
      throw error
    }
  }
  /// What the system answered last.
  private static func failure() -> POSIXError {
    POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
  }

  private static func isMissing(_ file: URL) -> Bool {
    var info = stat()
    return lstat(file.path(percentEncoded: false), &info) != 0 && errno == ENOENT
  }

  func replaceReader(with token: String?) throws {
    var info = stat()
    guard lstat(folder.path(percentEncoded: false), &info) == 0, info.st_uid == getuid(),
      info.st_mode & S_IFMT == S_IFDIR, info.st_mode & 0o077 == 0
    else { throw POSIXError(.EACCES) }
    let file = folder.appending(path: "update-reader")
    if let token {
      try write(Data(token.utf8), to: file)
    } else if unlink(file.path(percentEncoded: false)) != 0 && errno != ENOENT {
      throw Self.failure()
    }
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
  /// Writes down a program that was just started. Where that fails Stop would not find it, and then it may not run.
  func add(_ child: HostChild, _ process: any RunningDaemon, _ table: any ProcessTable)
    throws(Unrecorded) -> ProcessRecord
  {
    try add(pid: process.pid, role: child.rawValue, group: true, table)
  }
  func add(pid: Int32, role: String, group: Bool, _ table: any ProcessTable)
    throws(Unrecorded) -> ProcessRecord
  {
    guard case .there(let facts) = table.look(pid) else { throw .unseen }
    let record = ProcessRecord(pid: pid, facts, role: role, group: group, boot: table.boot())
    do { try add(record) } catch { throw Unrecorded(error) }
    return record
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
