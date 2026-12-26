import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing

@testable import DaemonHost

private let environment = ProcessInfo.processInfo.environment

/// The Stop command and the supervisor against the real daemon. The composition suite of `evals` starts these by name and
/// gives them what they need, so that alone they are left out.
@Suite("whole-daemon") struct WholeDaemonTests {
  /// A daemon that hangs in the middle of a dispatch. Nothing here asks it for anything.
  @Test(.enabled(if: environment["XINU_STOP_PID"] != nil, "needs a daemon; runs on GitHub's Mac"))
  func stopEndsADaemonThatHangs() async throws {
    let pid = try #require(environment["XINU_STOP_PID"].flatMap { Int32($0) })
    let run = RunFolder(data: URL(filePath: try #require(environment["XINU_STOP_DATA"])))
    let table = SystemProcesses()
    guard case .there(let facts) = table.look(pid) else {
      Issue.record("the daemon is not there")
      return
    }
    try run.add(.init(pid: pid, facts, role: "daemon", group: true, boot: table.boot()))
    let launchd = StubLaunchd()
    let answer = await StopCommand(
      run: run, labels: ["our.job"], app: "/no such app", launchd: launchd, table: table,
      clock: SystemClock())()
    #expect(answer.code == 0, "\(answer.warning)")
    #expect(table.members(of: pid)?.isEmpty == true)
    #expect(run.mark == .stopped)
    #expect(run.records() == .init())
    #expect(launchd.calls.withLock { $0 } == ["disable our.job", "unload our.job"])
  }

  /// A daemon that cannot start. After the fifth time it is only started to say what is wrong, and that one falls here
  /// too. `XINU_LIMIT_START`: its program and arguments, one on each line.
  @Test(
    .enabled(if: environment["XINU_LIMIT_START"] != nil, "needs a daemon; runs on GitHub's Mac"))
  func theFifthFailedStartIsTheLast() async throws {
    let command = try #require(environment["XINU_LIMIT_START"]).split(separator: "\n").map(
      String.init)
    let scratch = try Scratch()
    let run = RunFolder(data: scratch.url)
    let pids = Mutex<[(pid: Int32, rescues: Bool)]>([])
    let notices = Mutex<[String]>([])
    let launcher = Counted(
      launcher: Launcher(
        plan: { _ in
          LaunchPlan(
            program: command[0], arguments: Array(command.dropFirst()), data: scratch.url)
        }, log: { _ in }), note: { one in pids.withLock { $0.append(one) } })
    let table = SystemProcesses()
    let supervisor = Supervisor(
      .init(
        isOurs: { true }, launcher: launcher,
        serve: { daemon, _ in for await _ in daemon.channel.lines {} }, askToEnd: {},
        notify: { code, _ in notices.withLock { $0.append(code) } }, isRecorded: { true },
        run: run, table: table, clock: SystemClock()))
    await supervisor.start()
    for await now in await supervisor.conditions() { if case .down = now { break } }
    // The notice goes out just after.
    await until { !notices.withLock { $0.isEmpty } }
    await until { pids.withLock { $0.count > 5 } }
    await supervisor.stop()
    let started = pids.withLock { $0 }
    #expect(started.prefix(6).map(\.rescues) == [false, false, false, false, false, true])
    #expect(started.filter { !$0.rescues }.count == 5)
    #expect(notices.withLock { $0 } == ["daemon_down"])
    #expect(started.allSatisfy { table.look($0.pid) == .gone })
    #expect(run.records() == .init())
  }
}

private struct Counted: DaemonLaunching {
  let launcher: Launcher
  let note: @Sendable ((pid: Int32, rescues: Bool)) -> Void
  func launch(rescues: Bool) throws -> any RunningDaemon {
    let daemon = try launcher.launch(rescues: rescues)
    note((daemon.pid, rescues))
    return daemon
  }
}
