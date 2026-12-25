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
  /// The programs with such a path, of every account and without this one. Nil when one could not be read.
  func programs(where isWanted: (String) -> Bool) -> [RunningProgram]?
  /// This start of the Mac. A process of another one is gone, whatever has its number now.
  func boot() -> String?
  func signal(_ pid: Int32, _ signal: Int32)
}

extension ProcessTable {
  /// Those of the Xinu Host at `app`, and of every other one, wherever it was started from.
  func programs(ofHostAt app: String) -> [RunningProgram]? {
    programs { $0.hasPrefix(app + "/") || HostCopy.folder(of: $0) != nil }
  }
}

/// A Xinu Host in any folder. That a program lies in one says what it is called, and never that it is ours.
enum HostCopy {
  static let name = "Xinu Host.app"

  static func folder(of program: String) -> String? {
    program.range(of: "/\(name)/").map { String(program[..<$0.upperBound].dropLast()) }
  }
  /// The job of launchd that starts it at login.
  @Sendable static func label(_ folder: String) -> String? {
    let file = URL(filePath: folder).appending(path: "Contents/Info.plist")
    let info = NSDictionary(contentsOf: file)
    guard let label = info?["XinuAgentLabel"] as? String, !label.isEmpty else { return nil }
    return label
  }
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

  public func programs(where isWanted: (String) -> Bool) -> [RunningProgram]? {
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
        if isWanted(program) {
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
