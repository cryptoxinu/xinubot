import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing

@testable import DaemonHost

private final class Box: Sendable {
  let notices = Mutex<[String]>([])
  let ours = Mutex(true)
}

private final class Bench: Sendable {
  let clock = TestClock()
  let launcher: StubLauncher
  let scratch: Scratch
  let run: RunFolder
  let box = Box()
  let supervisor: Supervisor

  init(
    obeys: Set<Int32> = [SIGTERM, SIGKILL], greets: Bool = true,
    askToEnd: @escaping @Sendable (StubLauncher) -> Void = { $0.last.end(DaemonExit(code: 0)) }
  ) throws {
    let launcher = StubLauncher(obeys: obeys)
    let scratch = try Scratch()
    let run = RunFolder(data: scratch.url)
    let box = box
    self.launcher = launcher
    self.scratch = scratch
    self.run = run
    supervisor = Supervisor(
      .init(
        isOurs: { box.ours.withLock { $0 } }, launcher: launcher,
        serve: { channel, greeted in
          if greets { greeted() }
          for await _ in channel.lines {}
        },
        askToEnd: { askToEnd(launcher) },
        notify: { code, _ in box.notices.withLock { $0.append(code) } }, run: run,
        table: StubTable(), clock: clock))
  }

  func reaches(_ condition: HostCondition) async {
    for await now in await supervisor.conditions() where now == condition { return }
  }
}

@Suite("supervision") struct SupervisionTests {
  @Test func theFifthStartIsTheLast() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    for (n, pause) in [1.0, 2, 4, 8].enumerated() {
      await until { launcher.count == n + 1 }
      launcher.last.end(DaemonExit(code: 1))
      await until { clock.waits(pause) }
      clock.advance(pause - 0.1)
      #expect(launcher.count == n + 1)
      clock.advance(0.1)
    }
    await until { launcher.count == 5 }
    let failure = DaemonExit.Failure(step: "store", message: "store: the database is damaged")
    launcher.last.end(DaemonExit(code: 1, failure: failure))
    let why = "Xinu Bot stopped at the step store. store: the database is damaged"
    await b.reaches(.down(why))
    // The notice goes out just after.
    await until { !b.box.notices.withLock { $0.isEmpty } }
    #expect(b.box.notices.withLock { $0 } == ["daemon_down"])
    clock.advance(3600)
    #expect(launcher.count == 5)
    #expect(b.run.records().isEmpty)
    // "Try again" counts from the beginning.
    while launcher.count == 5 {
      await b.supervisor.start()
      await Task.yield()
    }
    launcher.last.end(DaemonExit(code: 1))
    await until { clock.waits(1) }
    clock.advance(1)
    await until { launcher.count == 7 }
    await b.supervisor.stop()
  }

  @Test func aFallNowAndThenIsForgiven() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    for n in 1...8 {
      await until { launcher.count == n }
      clock.advance(601)
      launcher.last.end(DaemonExit(code: nil))
      await until { clock.waits(1) }
      clock.advance(1)
    }
    await until { launcher.count == 9 }
    #expect(b.box.notices.withLock { $0.isEmpty })
    await b.supervisor.stop()
  }

  @Test func aTakenPortIsNotCounted() async throws {
    let b = try Bench(greets: false)
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    let failure = DaemonExit.Failure(step: "guard", message: "The port is taken.")
    for n in 1...12 {
      await until { launcher.count == n }
      launcher.last.end(DaemonExit(code: 75, failure: failure))
      await b.reaches(.portTaken(Supervisor.portSentence))
      await until { clock.waits(10) }
      clock.advance(10)
    }
    await until { launcher.count == 13 }
    #expect(b.box.notices.withLock { $0.isEmpty })
    await b.supervisor.stop()
  }

  @Test func whatIsNotOursIsNeverStarted() async throws {
    let b = try Bench()
    b.box.ours.withLock { $0 = false }
    await b.supervisor.start()
    await b.reaches(.notOurs)
    #expect(b.launcher.count == 0)
    await until { b.box.notices.withLock { $0 == ["security"] } }
  }

  @Test func theFilesAreCheckedBeforeEachStart() async throws {
    let b = try Bench()
    await b.supervisor.start()
    await b.reaches(.running)
    b.box.ours.withLock { $0 = false }
    b.launcher.last.end(DaemonExit(code: 1))
    await until { b.clock.waits(1) }
    b.clock.advance(1)
    await b.reaches(.notOurs)
    #expect(b.launcher.count == 1)
  }

  @Test func anOrderlyEndNeedsNoSignal() async throws {
    let b = try Bench()
    await b.supervisor.start()
    await b.reaches(.running)
    #expect(b.run.records().map(\.role) == ["daemon"])
    await b.supervisor.stop()
    #expect(await b.supervisor.condition == .stopped)
    #expect(b.launcher.last.signals.isEmpty)
    #expect(b.launcher.count == 1)
    #expect(b.run.records().isEmpty)
  }

  @Test func aDaemonThatHangsIsEnded() async throws {
    let b = try Bench(obeys: [SIGKILL], askToEnd: { _ in })
    let clock = b.clock
    await b.supervisor.start()
    await b.reaches(.running)
    let stop = Task { await b.supervisor.stop() }
    await until { clock.waits(10) }
    clock.advance(9.9)
    #expect(b.launcher.last.signals.isEmpty)
    clock.advance(0.1)
    await until { b.launcher.last.signals == [SIGTERM] && clock.waits(3) }
    clock.advance(3)
    await stop.value
    #expect(b.launcher.last.signals.contains(SIGKILL))
  }

  @Test func aDaemonWithoutItsChannelIsEnded() async throws {
    let b = try Bench()
    let clock = b.clock
    await b.supervisor.start()
    await b.reaches(.running)
    b.launcher.last.channel.close(.rejected)
    await until { clock.waits(10) }
    clock.advance(10)
    await until { b.launcher.last.signals == [SIGTERM] }
    await until { clock.waits(1) }
    await b.supervisor.stop()
  }

  @Test func afterAStopNothingStarts() async throws {
    let b = try Bench()
    try b.run.markStopped()
    await b.supervisor.start()
    #expect(b.launcher.count == 0)
    try b.run.clearStopped()
    await b.supervisor.start()
    await b.reaches(.running)
    await b.supervisor.stop()
  }
}

@Suite("stop-hung") struct StopTests {
  private func core(
    _ run: RunFolder, _ table: any ProcessTable, _ launchd: StubLaunchd, _ clock: any HostClock
  )
    -> StopCore
  {
    StopCore(run: run, labels: ["our.job"], launchd: launchd, table: table, clock: clock)
  }

  @Test func theAccountsBehindAProgramAreSeen() throws {
    let table = SystemProcesses()
    // It belongs to root, so this looks past our own account.
    #expect(table.accounts(running: "/sbin/launchd").contains(0))
    #expect(table.accounts(running: "/sbin").contains(0))
    #expect(table.accounts(running: "/sbin/launch").isEmpty)
  }

  @Test func onlyRecordedProcessesEnd() async throws {
    let scratch = try Scratch()
    let run = RunFolder(data: scratch.url)
    let all: Set<Int32> = [SIGTERM, SIGKILL]
    let table = StubTable([
      10: .init(start: 5, group: 10, obeys: all),
      11: .init(start: 6, group: 11, obeys: [SIGKILL]),
      12: .init(start: 7, group: 11, obeys: all),
      // The number of an old record, now of a program that is not ours.
      13: .init(start: 900, group: 13, obeys: all),
      14: .init(start: 901, group: 13, obeys: all),
      // A child whose leader is gone.
      16: .init(start: 9, group: 15, obeys: all),
      17: .init(start: 1, group: 17, obeys: all),
    ])
    for (pid, start, role) in [
      (Int32(11), 6, "daemon"), (10, 5, "host"), (13, 8, "browser"), (15, 8, "job"),
    ] {
      try run.add(.init(pid: pid, startedAt: start, role: role, group: role != "host"))
    }
    let (clock, launchd) = (TestClock(), StubLaunchd())
    let stop = Task { await core(run, table, launchd, clock).stop() }
    for _ in 0..<30 {
      await until { clock.sleepers == 1 }
      clock.advance(0.11)
    }
    #expect(await stop.value)
    #expect(table.rows.withLock { $0.keys.sorted() } == [13, 14, 17])
    let signals = table.signals.withLock { $0 }
    #expect(signals.first?.pid == 10)
    #expect(signals.last?.pid == 11 && signals.last?.signal == SIGKILL)
    #expect(launchd.calls.withLock { $0 } == ["disable our.job", "unload our.job"])
    #expect(run.isStopped)
    #expect(run.records().isEmpty)
  }

  @Test func aSuspendedDaemonAndItsChildEnd() async throws {
    let scratch = try Scratch()
    let run = RunFolder(data: scratch.url)
    let daemon = try shell("trap '' TERM; /bin/sleep 600 & echo ready >&3; wait").launch()
    for await _ in daemon.channel.lines { break }
    let table = SystemProcesses()
    let start = try #require(table.startTime(daemon.pid))
    try run.add(.init(pid: daemon.pid, startedAt: start, role: "daemon", group: true))
    kill(daemon.pid, SIGSTOP)
    let began = ContinuousClock.now
    #expect(await core(run, table, StubLaunchd(), SystemClock()).stop())
    #expect(ContinuousClock.now - began < .seconds(8))
    #expect(await daemon.ended() == DaemonExit(code: nil))
    #expect(table.members(of: daemon.pid).isEmpty)
  }

  @Test func whatWillNotEndIsSaid() async throws {
    let scratch = try Scratch()
    let run = RunFolder(data: scratch.url)
    try run.add(.init(pid: 10, startedAt: 5, role: "daemon", group: false))
    let clock = TestClock()
    let table = StubTable([10: .init(start: 5, group: 10, obeys: [])])
    let stop = Task { await core(run, table, StubLaunchd(), clock).stop() }
    for _ in 0..<50 {
      await until { clock.sleepers == 1 }
      clock.advance(0.11)
    }
    #expect(await stop.value == false)
    #expect(run.records().count == 1)
  }
}
