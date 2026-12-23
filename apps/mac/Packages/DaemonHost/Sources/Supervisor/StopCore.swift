import Darwin
import Foundation
import HelperCore

public protocol Launchd: Sendable {
  /// It is not started again, now or at login, until `enable`.
  func disable(_ label: String)
  func enable(_ label: String)
  /// Ends the job and unloads it.
  func unload(_ label: String)
}

public struct SystemLaunchd: Launchd {
  public init() {}
  public func disable(_ label: String) { run(["disable", "gui/\(getuid())/\(label)"]) }
  public func enable(_ label: String) { run(["enable", "gui/\(getuid())/\(label)"]) }
  public func unload(_ label: String) { run(["bootout", "gui/\(getuid())/\(label)"]) }

  /// Starts the job now. False when launchd does not know it.
  public func begin(_ label: String) -> Bool { run(["kickstart", "gui/\(getuid())/\(label)"]) }

  @discardableResult
  private func run(_ arguments: [String]) -> Bool {
    let process = Process()
    process.executableURL = URL(filePath: "/bin/launchctl")
    process.arguments = arguments
    process.environment = [:]
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    // A job that is not loaded is what is wanted, so its answer does not matter; the process check decides.
    guard (try? process.run()) != nil else { return false }
    process.waitUntilExit()
    return process.terminationStatus == 0
  }
}

/// Stop, without a word to the daemon: it works when the daemon hangs (rule 19).
public struct StopCore: Sendable {
  public static let patience: Double = 3

  private let run: RunFolder
  private let labels: [String]
  private let launchd: any Launchd
  private let table: any ProcessTable
  private let clock: any HostClock

  public init(
    run: RunFolder, labels: [String], launchd: any Launchd, table: any ProcessTable,
    clock: any HostClock
  ) {
    self.run = run
    self.labels = labels
    self.launchd = launchd
    self.table = table
    self.clock = clock
  }

  /// True when nothing of ours runs any more and nothing will start by itself.
  public func stop() async -> Bool {
    var marked = true
    do { try run.markStopped() } catch { marked = false }
    // First what would start the others again.
    for label in labels { launchd.disable(label) }
    let known = run.records()
    // The helper goes first, so that it does not start the daemon again. The mark holds it back as well.
    for pid in known.sorted(by: { $0.role == "host" && $1.role != "host" }).flatMap(processes) {
      table.signal(pid, SIGTERM)
    }
    for label in labels { launchd.unload(label) }
    let step = 0.1
    for _ in 0..<Int(Self.patience / step) where !left(known).isEmpty {
      try? await clock.sleep(seconds: step)
    }
    // What was recorded while we waited ends too.
    let all = known + run.records().filter { !known.contains($0) }
    for pid in left(all) { table.signal(pid, SIGKILL) }
    for _ in 0..<20 where !left(all).isEmpty { try? await clock.sleep(seconds: step) }
    guard left(all).isEmpty else { return false }
    for record in all { run.remove(pid: record.pid) }
    return marked
  }

  private func left(_ records: [ProcessRecord]) -> [Int32] { records.flatMap(processes) }

  /// The processes of a record that are still ours.
  private func processes(_ record: ProcessRecord) -> [Int32] {
    let start = table.startTime(record.pid)
    // The number went to a process that has nothing to do with us.
    if let start, start != record.startedAt { return [] }
    let own = start == nil ? [] : [record.pid]
    guard record.group else { return own }
    // Without its leader a group keeps its number, which no new process can take while a member lives.
    return own
      + table.members(of: record.pid).filter { pid in
        pid != record.pid && pid != getpid() && (table.startTime(pid) ?? 0) >= record.startedAt
      }
  }
}
