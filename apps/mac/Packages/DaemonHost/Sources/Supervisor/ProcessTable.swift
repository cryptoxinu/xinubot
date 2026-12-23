import Darwin
import Foundation

/// What a look at something gave. "Not known" is never taken for one of the others.
public enum Seen<Value: Sendable>: Sendable {
  case gone
  case there(Value)
  case unknown
}
extension Seen: Equatable where Value: Equatable {}

public struct ProcessFacts: Sendable, Equatable {
  /// When it began: Unix seconds, and the microseconds after them.
  public var seconds: Int
  public var micros: Int
  public var account: UInt32
  public init(seconds: Int, micros: Int, account: UInt32) {
    self.seconds = seconds
    self.micros = micros
    self.account = account
  }
}

public struct RunningProgram: Sendable, Equatable {
  public let pid: Int32
  public let account: UInt32
  public let path: String
  public init(pid: Int32, account: UInt32, path: String) {
    self.pid = pid
    self.account = account
    self.path = path
  }
}

public protocol ProcessTable: Sendable {
  /// One that only waits to be collected is gone.
  func look(_ pid: Int32) -> Seen<ProcessFacts>
  /// The processes of a group. Nil when they could not be read.
  func members(of group: Int32) -> [Int32: ProcessFacts]?
  /// The programs at this path or below it, of every account and without this one. Nil when one could not be read.
  func programs(under path: String) -> [RunningProgram]?
  /// This start of the Mac. A process of another one is gone, whatever has its number now.
  func boot() -> String?
  func signal(_ pid: Int32, _ signal: Int32)
}

public struct SystemProcesses: ProcessTable {
  public init() {}

  public func look(_ pid: Int32) -> Seen<ProcessFacts> {
    guard pid > 1 else { return .gone }
    guard let found = list(KERN_PROC_PID, pid) else { return .unknown }
    return found.first { $0.kp_proc.p_pid == pid }.map { .there(Self.facts($0)) } ?? .gone
  }

  public func members(of group: Int32) -> [Int32: ProcessFacts]? {
    guard group > 1 else { return [:] }
    return list(KERN_PROC_PGRP, group).map { all in
      Dictionary(all.map { ($0.kp_proc.p_pid, Self.facts($0)) }, uniquingKeysWith: { $1 })
    }
  }

  public func boot() -> String? {
    var bytes = [UInt8](repeating: 0, count: 64)
    var size = bytes.count
    guard sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0) == 0 else { return nil }
    let text = String(decoding: bytes.prefix(size).prefix { $0 != 0 }, as: UTF8.self)
    return text.isEmpty ? nil : text
  }

  public func signal(_ pid: Int32, _ signal: Int32) {
    if pid > 1 { kill(pid, signal) }
  }

  public func programs(under path: String) -> [RunningProgram]? {
    guard let all = list(KERN_PROC_ALL, 0) else { return nil }
    var found: [RunningProgram] = []
    for info in all where info.kp_proc.p_pid > 0 && info.kp_proc.p_pid != getpid() {
      let pid = info.kp_proc.p_pid
      switch program(pid) {
      case .gone: continue
      case .unknown:
        // Mostly a program whose file was removed while it runs. The kernel still has its short name.
        if Self.names.contains(Self.shortName(info)) { return nil }
      case .there(let program):
        if program == path || program.hasPrefix(path + "/") {
          found.append(.init(pid: pid, account: Self.facts(info).account, path: program))
        }
      }
    }
    return found
  }
  private static let names: Set = ["Xinu Host", "xinud", "xinu-stop"]

  private func program(_ pid: Int32) -> Seen<String> {
    var bytes = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
    errno = 0
    guard proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0 else {
      return errno == ESRCH ? .gone : .unknown
    }
    return .there(String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self))
  }

  private static func facts(_ info: kinfo_proc) -> ProcessFacts {
    let start = info.kp_proc.p_starttime
    return ProcessFacts(
      seconds: start.tv_sec, micros: Int(start.tv_usec), account: info.kp_eproc.e_ucred.cr_uid)
  }
  private static func shortName(_ info: kinfo_proc) -> String {
    withUnsafeBytes(of: info.kp_proc.p_comm) {
      String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
    }
  }

  /// Nil when the kernel did not answer in full.
  private func list(_ kind: Int32, _ value: Int32) -> [kinfo_proc]? {
    var name = [CTL_KERN, KERN_PROC, kind, value]
    let one = MemoryLayout<kinfo_proc>.stride
    for _ in 0..<5 {
      var size = 0
      if kind == KERN_PROC_PID {
        size = one
      } else {
        guard sysctl(&name, 4, nil, &size, nil, 0) == 0 else { return errno == ESRCH ? [] : nil }
        // Some may begin before the next call.
        size += 64 * one
      }
      var all = [kinfo_proc](repeating: kinfo_proc(), count: size / one)
      size = all.count * one
      if sysctl(&name, 4, &all, &size, nil, 0) == 0 {
        return all.prefix(size / one).filter { Int32($0.kp_proc.p_stat) != SZOMB }
      }
      if errno == ESRCH { return [] }
      if errno != ENOMEM { return nil }
    }
    return nil
  }
}
