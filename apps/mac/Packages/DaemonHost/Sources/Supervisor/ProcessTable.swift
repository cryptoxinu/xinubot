import Darwin
import Foundation

public protocol ProcessTable: Sendable {
  /// When the process began, in Unix seconds; nil when it is gone or only waits to be collected.
  func startTime(_ pid: Int32) -> Int?
  /// The processes of a group.
  func members(of group: Int32) -> [Int32]
  func signal(_ pid: Int32, _ signal: Int32)
}

public struct SystemProcesses: ProcessTable {
  public init() {}

  public func startTime(_ pid: Int32) -> Int? {
    guard pid > 1 else { return nil }
    var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0,
      Int32(info.kp_proc.p_stat) != SZOMB
    else { return nil }
    return info.kp_proc.p_starttime.tv_sec
  }

  public func members(of group: Int32) -> [Int32] {
    guard group > 1 else { return [] }
    let size = proc_listpids(UInt32(PROC_PGRP_ONLY), UInt32(group), nil, 0)
    guard size > 0 else { return [] }
    var pids = [Int32](repeating: 0, count: Int(size) / MemoryLayout<Int32>.stride + 16)
    let got = proc_listpids(
      UInt32(PROC_PGRP_ONLY), UInt32(group), &pids, Int32(pids.count * MemoryLayout<Int32>.stride))
    return pids.prefix(max(0, Int(got)) / MemoryLayout<Int32>.stride).filter {
      startTime($0) != nil
    }
  }

  public func signal(_ pid: Int32, _ signal: Int32) {
    if pid > 1 { kill(pid, signal) }
  }

  /// The accounts that run a program at this path or below it, ours or not.
  public func accounts(running path: String) -> Set<UInt32> {
    var pids = [Int32](repeating: 0, count: 16_384)
    let size = Int32(pids.count * MemoryLayout<Int32>.stride)
    let got = proc_listpids(UInt32(PROC_ALL_PIDS), 0, &pids, size)
    let found = pids.prefix(max(0, Int(got)) / MemoryLayout<Int32>.stride).compactMap { pid in
      program(pid).flatMap { $0 == path || $0.hasPrefix(path + "/") ? owner(pid) : nil }
    }
    return Set(found)
  }

  private func program(_ pid: Int32) -> String? {
    var bytes = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0 else { return nil }
    return String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
  }
  private func owner(_ pid: Int32) -> UInt32? {
    var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
    return info.kp_eproc.e_ucred.cr_uid
  }
}

/// One process of ours, written down when it starts, so that Stop can find it without asking anybody.
public struct ProcessRecord: Codable, Sendable, Equatable {
  public var pid: Int32
  /// Unix seconds.
  public var startedAt: Int
  /// `host`, `daemon`, `browser`, `container` or `job`.
  public var role: String
  /// It leads a group of its own, which ends with it.
  public var group: Bool
  public init(pid: Int32, startedAt: Int, role: String, group: Bool) {
    self.pid = pid
    self.startedAt = startedAt
    self.role = role
    self.group = group
  }
}

/// `run/` of the data folder: the records of our processes, and the mark that the owner stopped everything.
public struct RunFolder: Sendable {
  public let folder: URL
  public init(data: URL) { folder = data.appending(path: "run") }

  private var processes: URL { folder.appending(path: "processes") }
  private var mark: URL { folder.appending(path: "stopped") }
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

  public var isStopped: Bool {
    // A mark that cannot be read counts, so that a fault starts nothing.
    var info = stat()
    return lstat(mark.path(percentEncoded: false), &info) == 0 || errno != ENOENT
  }
  public func markStopped() throws {
    try make(folder)
    try write(Data(), to: mark)
  }
  /// The owner starts it again. It comes back paused (rule 20), so that comes first.
  public func clearStopped() throws {
    guard isStopped else { return }
    try write(Data(), to: pause)
    try FileManager.default.removeItem(at: mark)
  }

  public func add(_ record: ProcessRecord) throws {
    try make(folder)
    try make(processes)
    let file = processes.appending(path: "\(record.pid).json")
    try write(JSONEncoder().encode(record), to: file)
  }
  public func remove(pid: Int32) {
    try? FileManager.default.removeItem(at: processes.appending(path: "\(pid).json"))
  }
  public func records() -> [ProcessRecord] {
    let files =
      (try? FileManager.default.contentsOfDirectory(at: processes, includingPropertiesForKeys: nil))
      ?? []
    return files.filter { $0.pathExtension == "json" }.compactMap { file in
      (try? Data(contentsOf: file)).flatMap {
        try? JSONDecoder().decode(ProcessRecord.self, from: $0)
      }
    }
  }
}
