import Foundation
import HelperCore
import HelperTestSupport
import Synchronization

@testable import DaemonHost

/// A folder that is gone when the test ends.
final class Scratch: Sendable {
  let url: URL
  init() throws {
    // Short, as the path of a socket has room for 103 bytes.
    let made = URL.forTests.appending(
      path: "xt-\(UUID().uuidString.suffix(12))")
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

/// Another process that writes to a data folder, as a daemon does that outlived its Xinu Host.
final class OtherWriter {
  private let process = Process()
  private let input = Pipe()
  private let exit: AsyncStream<Void>
  init(in data: URL) async throws {
    exit = process.ending()
    let run = data.appending(path: "run")
    try FileManager.default.createDirectory(at: run, withIntermediateDirectories: true)
    let sign = data.appending(path: "it-has-the-lock").path
    try? FileManager.default.removeItem(atPath: sign)
    process.executableURL = URL(filePath: "/usr/bin/sqlite3")
    process.arguments = ["-batch", "-bail", run.appending(path: "writer.lock").path]
    process.standardInput = input
    process.standardOutput = FileHandle.nullDevice
    try process.run()
    let orders = "BEGIN EXCLUSIVE;\nSELECT writefile('\(sign)', 'x');\n"
    try input.fileHandleForWriting.write(contentsOf: Data(orders.utf8))
    while !FileManager.default.fileExists(atPath: sign) {
      guard process.isRunning else { throw CocoaError(.executableRuntimeMismatch) }
      try await Task.sleep(for: .milliseconds(5))
    }
  }
  func end() async {
    process.terminate()
    for await _ in exit {}
  }
  deinit { if process.isRunning { process.terminate() } }
}

final class Lines: Sendable {
  private let data = Mutex(Data())
  func add(_ more: Data) { data.withLock { $0 += more } }
  var text: String { String(decoding: data.withLock { $0 }, as: UTF8.self) }
}

func shell(_ script: String, log: Lines = Lines()) throws -> Launcher {
  // It lives as long as the launcher does.
  let scratch = try Scratch()
  return Launcher(
    plan: { _ in LaunchPlan(program: "/bin/sh", arguments: ["-c", script], data: scratch.url) },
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
  /// The end that the process holds.
  let far: LineChannel
  private let obeys: Set<Int32>
  private let state = Mutex(Now())
  private let atEnd: @Sendable () -> Void
  var signals: [Int32] { state.withLock { $0.signals } }

  init(pid: Int32, obeys: Set<Int32>, atEnd: @escaping @Sendable () -> Void = {}) {
    var ends: [Int32] = [0, 0]
    precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    self.pid = pid
    self.obeys = obeys
    self.atEnd = atEnd
    channel = LineChannel(descriptor: ends[0])
    far = LineChannel(descriptor: ends[1])
  }
  func signal(_ signal: Int32) {
    state.withLock { $0.signals.append(signal) }
    if obeys.contains(signal) { end(DaemonExit(code: nil)) }
  }
  func end(_ exit: DaemonExit) {
    // How it ended is settled before anybody can see that it is gone, as with a real process.
    state.withLock { if $0.exit == nil { $0.exit = exit } }
    atEnd()
    channel.close(.exit)
    far.close(.exit)
    let waiting = state.withLock { state in
      defer { state.waiting = [] }
      return state.waiting.map { ($0, state.exit ?? exit) }
    }
    for (one, exit) in waiting { one.resume(returning: exit) }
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

final class StubLauncher: DaemonLaunching, HouseLaunching {
  let made = Mutex<[StubDaemon]>([])
  let obeys: Set<Int32>
  /// Where its daemons stand for as long as they live.
  let table = StubTable()
  /// Its daemons end like this before anybody can look at them.
  let endsAtOnce = Mutex<DaemonExit?>(nil)
  /// Happens as one of its programs has just begun.
  let whenMade = Mutex<(@Sendable () -> Void)?>(nil)
  init(obeys: Set<Int32> = [SIGTERM, SIGKILL]) { self.obeys = obeys }
  var count: Int { made.withLock { $0.count } }
  var last: StubDaemon { made.withLock { $0.last! } }
  /// Which of its daemons were started only to say what is wrong.
  let rescues = Mutex<[Bool]>([])
  /// The plans of the house, and the connections to the daemon that its programs got.
  let houses = Mutex<[(plan: LaunchPlan, daemon: LineChannel)]>([])
  func launch(_ plan: LaunchPlan, daemon: Int32) throws -> any RunningDaemon {
    houses.withLock { $0.append((plan, LineChannel(descriptor: dup(daemon)))) }
    let one = make()
    whenMade.withLock { $0 }?()
    return one
  }
  func launch(rescues: Bool) throws -> any RunningDaemon {
    self.rescues.withLock { $0.append(rescues) }
    return make()
  }
  private func make() -> any RunningDaemon {
    made.withLock { all in
      let (pid, table) = (Int32(100_000 + all.count), table)
      table.rows.withLock { $0[pid] = .init(start: 1, group: pid, obeys: []) }
      let one = StubDaemon(pid: pid, obeys: obeys) { table.rows.withLock { $0[pid] = nil } }
      all.append(one)
      if let exit = endsAtOnce.withLock({ $0 }) { one.end(exit) }
      return one
    }
  }
}

/// Processes by number. A signal it is told to obey ends one.
final class StubTable: ProcessTable {
  struct Row {
    var start: Int
    var micros = 0
    var group: Int32
    var obeys: Set<Int32>
    var account = getuid()
    var program = "/bin/x"
  }
  struct Blind { var pids: Set<Int32> = [], groups = false, programs = false }
  let rows: Mutex<[Int32: Row]>
  let signals = Mutex<[(pid: Int32, signal: Int32)]>([])
  /// What the kernel does not answer.
  let blind = Mutex(Blind())
  let started = Mutex<String?>("boot 1")
  /// The test itself stands for Xinu Host.
  let hostLives = Mutex(true)
  init(_ rows: [Int32: Row] = [:]) { self.rows = Mutex(rows) }

  private func facts(_ row: Row) -> ProcessFacts {
    .init(seconds: row.start, micros: row.micros, account: row.account)
  }
  func look(_ pid: Int32) -> Seen<ProcessFacts> {
    if blind.withLock({ $0.pids.contains(pid) }) { return .unknown }
    if pid == getpid(), hostLives.withLock({ $0 }) {
      return .there(.init(seconds: 1, micros: 0, account: getuid()))
    }
    return rows.withLock { $0[pid] }.map { .there(facts($0)) } ?? .gone
  }
  func members(of group: Int32) -> [Int32: ProcessFacts]? {
    if blind.withLock({ $0.groups }) { return nil }
    return rows.withLock { $0.filter { $0.value.group == group }.mapValues(facts) }
  }
  func programs(where isWanted: (String) -> Bool) -> [RunningProgram]? {
    if blind.withLock({ $0.programs }) { return nil }
    return rows.withLock { rows in
      rows.filter { isWanted($0.value.program) }.map {
        .init(pid: $0.key, account: $0.value.account, path: $0.value.program)
      }
    }
  }
  func boot() -> String? { started.withLock { $0 } }
  func signal(_ pid: Int32, _ signal: Int32) {
    signals.withLock { $0.append((pid, signal)) }
    if pid == getpid() { hostLives.withLock { $0 = false } }
    rows.withLock { if $0[pid]?.obeys.contains(signal) == true { $0[pid] = nil } }
  }
}

final class StubLaunchd: Launchd {
  struct Job { var isLoaded: Bool? = true, isDisabled: Bool? = false, obeys = true }
  let calls = Mutex<[String]>([])
  let job = Mutex(Job())
  let whenAsked = Mutex<@Sendable () -> Void>({})
  private func note(_ call: String) { calls.withLock { $0.append(call) } }
  func disable(_ label: String) async -> Bool {
    note("disable \(label)")
    return job.withLock { job in
      if job.obeys { job.isDisabled = true }
      return job.obeys
    }
  }
  func enable(_ label: String) async -> Bool {
    note("enable \(label)")
    return job.withLock { job in
      if job.obeys { job.isDisabled = false }
      return job.obeys
    }
  }
  func unload(_ label: String) async {
    note("unload \(label)")
    job.withLock { if $0.obeys { $0.isLoaded = false } }
  }
  func isLoaded(_ label: String) async -> Bool? { job.withLock { $0.isLoaded } }
  func isDisabled(_ label: String) async -> Bool? {
    whenAsked.withLock { $0 }()
    return job.withLock { $0.isDisabled }
  }
}

/// Moves the clock on whenever somebody waits for it, until the work is done.
func finish<T: Sendable>(_ clock: TestClock, _ work: @escaping @Sendable () async -> T) async -> T {
  let isDone = Mutex(false)
  let task = Task {
    defer { isDone.withLock { $0 = true } }
    return await work()
  }
  while !isDone.withLock({ $0 }) {
    if clock.sleepers > 0 { clock.advance(0.11) }
    // A time limit is a sleeper too, and what it limits works with the real disk. Without this pause a slow computer
    // comes to the end of the limit before the work had its turn.
    try? await Task.sleep(for: .milliseconds(2))
  }
  return await task.value
}
