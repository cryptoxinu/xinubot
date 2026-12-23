import Foundation
import HelperCore
import HelperTestSupport
import Synchronization

@testable import DaemonHost

/// A folder that is gone when the test ends.
final class Scratch: Sendable {
  let url: URL
  init() throws {
    let made = FileManager.default.temporaryDirectory.appending(path: "xinu-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: made, withIntermediateDirectories: true)
    url = made.resolvingSymlinksInPath()
  }
  deinit { try? FileManager.default.removeItem(at: url) }
  func write(_ name: String, _ text: String) throws {
    let file = url.appending(path: name)
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: file)
  }
}

final class Lines: Sendable {
  private let data = Mutex(Data())
  func add(_ more: Data) { data.withLock { $0 += more } }
  var text: String { String(decoding: data.withLock { $0 }, as: UTF8.self) }
}

func shell(_ script: String, log: Lines = Lines()) -> Launcher {
  Launcher(
    plan: {
      LaunchPlan(
        program: "/bin/sh", arguments: ["-c", script], home: "/var/empty", temporary: "/tmp")
    },
    log: { log.add($0) })
}

/// A daemon without a process. It ends when the test, or a signal, says so.
final class StubDaemon: RunningDaemon {
  private struct Now {
    var exit: DaemonExit?
    var waiting: [CheckedContinuation<DaemonExit, Never>] = []
    var signals: [Int32] = []
  }
  let pid: Int32
  let channel: LineChannel
  private let far: LineChannel
  private let obeys: Set<Int32>
  private let state = Mutex(Now())
  var signals: [Int32] { state.withLock { $0.signals } }

  init(pid: Int32, obeys: Set<Int32>) {
    var ends: [Int32] = [0, 0]
    precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    self.pid = pid
    self.obeys = obeys
    channel = LineChannel(descriptor: ends[0])
    far = LineChannel(descriptor: ends[1])
  }
  func signal(_ signal: Int32) {
    state.withLock { $0.signals.append(signal) }
    if obeys.contains(signal) { end(DaemonExit(code: nil)) }
  }
  func end(_ exit: DaemonExit) {
    channel.close(.exit)
    far.close(.exit)
    let waiting = state.withLock { state in
      if state.exit == nil { state.exit = exit }
      defer { state.waiting = [] }
      return state.waiting
    }
    for one in waiting { one.resume(returning: exit) }
  }
  func ended() async -> DaemonExit {
    await withCheckedContinuation { one in
      let exit = state.withLock { state in
        if state.exit == nil { state.waiting.append(one) }
        return state.exit
      }
      if let exit { one.resume(returning: exit) }
    }
  }
}

final class StubLauncher: DaemonLaunching {
  let made = Mutex<[StubDaemon]>([])
  let obeys: Set<Int32>
  init(obeys: Set<Int32> = [SIGTERM, SIGKILL]) { self.obeys = obeys }
  var count: Int { made.withLock { $0.count } }
  var last: StubDaemon { made.withLock { $0.last! } }
  func launch() throws -> any RunningDaemon {
    made.withLock { all in
      let one = StubDaemon(pid: Int32(100_000 + all.count), obeys: obeys)
      all.append(one)
      return one
    }
  }
}

/// Processes by number. A signal it is told to obey ends one.
final class StubTable: ProcessTable {
  struct Row { var start: Int, group: Int32, obeys: Set<Int32> }
  let rows: Mutex<[Int32: Row]>
  let signals = Mutex<[(pid: Int32, signal: Int32)]>([])
  init(_ rows: [Int32: Row] = [:]) { self.rows = Mutex(rows) }
  func startTime(_ pid: Int32) -> Int? {
    rows.withLock { $0[pid]?.start ?? (pid >= 100_000 ? 1 : nil) }
  }
  func members(of group: Int32) -> [Int32] {
    rows.withLock { $0.filter { $0.value.group == group }.keys.sorted() }
  }
  func signal(_ pid: Int32, _ signal: Int32) {
    signals.withLock { $0.append((pid, signal)) }
    rows.withLock { if $0[pid]?.obeys.contains(signal) == true { $0[pid] = nil } }
  }
}

final class StubLaunchd: Launchd {
  let calls = Mutex<[String]>([])
  func disable(_ label: String) { calls.withLock { $0.append("disable \(label)") } }
  func enable(_ label: String) { calls.withLock { $0.append("enable \(label)") } }
  func unload(_ label: String) { calls.withLock { $0.append("unload \(label)") } }
}
