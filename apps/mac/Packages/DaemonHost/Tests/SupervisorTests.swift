import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing

@testable import DaemonHost

private final class Box: Sendable {
  let notices = Mutex<[String]>([])
  let ours = Mutex(true)
  let unrecorded = Mutex<Unrecorded?>(nil)
  let staysDown = Mutex<String?>(nil)
  let mayNotStart = Mutex<String?>(nil)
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
        serve: { daemon, greeted in
          if greets { greeted() }
          for await _ in daemon.channel.lines {}
        },
        askToEnd: { askToEnd(launcher) },
        notify: { code, _ in box.notices.withLock { $0.append(code) } },
        unrecorded: { box.unrecorded.withLock { $0 } },
        staysDown: { box.staysDown.withLock { $0 } },
        beforeStart: { box.mayNotStart.withLock { $0 } }, run: run, table: launcher.table,
        clock: clock))
  }

  func reaches(_ condition: HostCondition) async {
    for await now in await supervisor.conditions() where now == condition { return }
  }
}

@Suite("supervision") struct SupervisionTests {
  /// Lets it fall as often as it is started, up to the fifth time. `before`: how often it was started until then.
  private func fallsFiveTimes(
    _ b: Bench, before: Int = 0, _ exit: DaemonExit = DaemonExit(code: 1)
  ) async {
    let (launcher, clock) = (b.launcher, b.clock)
    for (n, pause) in [1.0, 2, 4, 8].enumerated() {
      await until { launcher.count == before + n + 1 }
      launcher.last.end(exit)
      await until { clock.waits(pause) }
      clock.advance(pause - 0.1)
      #expect(launcher.count == before + n + 1)
      clock.advance(0.1)
    }
    await until { launcher.count == before + 5 }
    launcher.last.end(exit)
  }

  @Test func afterTheFifthFallItOnlySaysWhatIsWrongAndThenItIsTriedAgain() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    let failure = DaemonExit.Failure(step: "store", message: "store: the database is damaged")
    let why = "Xinu Bot stopped at the step store. store: the database is damaged"
    await b.supervisor.start()
    var count = 0
    // It is given up for 10 minutes, then for 20, 40 and 60, and never for good.
    for lasts in [600.0, 1200, 2400, 3600, 3600] {
      await fallsFiveTimes(b, before: count, DaemonExit(code: 1, failure: failure))
      count += 6
      await until { [count] in launcher.count == count }
      #expect(launcher.rescues.withLock { $0.filter { $0 }.count } == count / 6)
      #expect(launcher.rescues.withLock { $0.last } == true)
      await b.reaches(.down(why))
      await until { clock.waits(lasts) }
      clock.advance(lasts - 1)
      #expect(launcher.count == count)
      clock.advance(1)
      await until { [count] in launcher.count == count + 1 }
      #expect(launcher.rescues.withLock { $0.last } == false)
    }
    // The Mac says it once.
    #expect(b.box.notices.withLock { $0 } == ["daemon_down"])
    await b.supervisor.stop()
    #expect(await b.supervisor.condition == .stopped)
    #expect(b.run.records().all.isEmpty)
  }

  /// Whoever makes room waits ten minutes at most, however long the disk was full.
  @Test func onAFullDiskItSaysSoAndIsTriedAgainEveryTenMinutes() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    let failure = DaemonExit.Failure(
      step: "restore", message: "the disk is full", error: "disk_low")
    await b.supervisor.start()
    var count = 0
    for _ in 1...4 {
      await fallsFiveTimes(b, before: count, DaemonExit(code: 1, failure: failure))
      count += 6
      await until { [count] in launcher.count == count }
      await b.reaches(.down(Supervisor.fullDisk))
      await until { clock.waits(600) }
      clock.advance(600)
      await until { [count] in launcher.count == count + 1 }
      #expect(launcher.rescues.withLock { $0.last } == false)
    }
    #expect(b.box.notices.withLock { $0 } == ["daemon_down"])
    await b.supervisor.stop()
  }

  /// Only a full disk is called one. Everything else has its own words, and its own pauses.
  @Test(.timeLimit(.minutes(1))) func whyItCouldNotBeWrittenDownIsSaidAsItIs() async throws {
    let refused = Unrecorded(code: EACCES)
    #expect(refused.sentence.hasSuffix("This Mac says: Permission denied (13)."))
    let cases: [(Unrecorded, String, [Double])] = [
      (Unrecorded(code: ENOSPC), Supervisor.fullDisk, [600, 600]),
      (refused, refused.sentence, [600, 1200]),
      (.unseen, Unrecorded.unseen.sentence, [600, 1200]),
    ]
    for (why, words, lasts) in cases {
      let b = try Bench()
      let clock = b.clock
      b.box.unrecorded.withLock { $0 = why }
      await b.supervisor.start()
      // Twice, as only the second time shows whether the pause has grown.
      for last in lasts {
        for pause in [1.0, 2, 4, 8] {
          await until { clock.waits(pause) }
          clock.advance(pause)
        }
        await b.reaches(.down(words))
        await until { clock.waits(last) }
        clock.advance(last)
      }
      #expect(b.launcher.count == 0)
      await b.supervisor.stop()
    }
  }

  @Test func theAnswerOfTheSystemIsKept() throws {
    let b = try Bench()
    let processes = b.run.folder.appending(path: "processes").path(percentEncoded: false)
    try b.run.add(.init(pid: 7, startedAt: 1, role: "job", group: true))
    #expect(chmod(processes, 0o500) == 0)
    defer { chmod(processes, 0o700) }
    #expect(throws: Unrecorded(code: EACCES)) {
      try b.run.add(pid: getpid(), role: "host", group: false, SystemProcesses())
    }
    let inside = NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
    let full = CocoaError(.fileWriteOutOfSpace, userInfo: [NSUnderlyingErrorKey: inside])
    #expect(Unrecorded(full).isFull)
    #expect(!Unrecorded(CocoaError(.fileWriteUnknown)).isFull)
  }

  @Test func alsoTheOneThatSaysWhatIsWrongIsStartedAgainWhenItFalls() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    await fallsFiveTimes(b)
    for n in 6...9 {
      await until { launcher.count == n }
      launcher.last.end(DaemonExit(code: 1))
      await until { clock.waits(15) }
      clock.advance(15)
    }
    await until { launcher.count == 10 }
    #expect(launcher.rescues.withLock { $0.suffix(5) } == [true, true, true, true, true])
    // A Stop in the pause between two of them ends it too.
    launcher.last.end(DaemonExit(code: 1))
    await until { clock.waits(15) }
    await b.supervisor.stop()
    #expect(await b.supervisor.condition == .stopped)
    #expect(clock.sleepers == 0)
    #expect(launcher.count == 10)
  }

  @Test func tryAgainEndsItAndCountsFromTheBeginning() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    await fallsFiveTimes(b)
    await until { launcher.count == 6 }
    await b.supervisor.start()
    await until { launcher.count == 7 }
    #expect(launcher.rescues.withLock { $0.last } == false)
    launcher.last.end(DaemonExit(code: 1))
    await until { clock.waits(1) }
    clock.advance(1)
    await until { launcher.count == 8 }
    await b.supervisor.stop()
  }

  /// A restore that stopped waits for its owner, also where the end looks like one that is tried again.
  @Test(arguments: [
    DaemonExit(code: 1),
    DaemonExit(code: 75, failure: .init(step: "a", message: "b", reason: "port_taken")),
  ])
  func anEndThatOnlyTheOwnerCanHelpIsTheLast(end: DaemonExit) async throws {
    let b = try Bench()
    await b.supervisor.start()
    await b.reaches(.greeted)
    #expect(await b.supervisor.isRunning)
    b.box.staysDown.withLock { $0 = "The backup is damaged." }
    b.launcher.last.end(end)
    await b.reaches(.waitsForOwner("The backup is damaged."))
    await until { !b.box.notices.withLock { $0.isEmpty } }
    #expect(b.box.notices.withLock { $0 } == ["daemon_down"])
    b.clock.advance(3600)
    #expect(b.launcher.count == 1)
    #expect(await !b.supervisor.isRunning)
    // The owner has chosen, so it may start.
    b.box.staysDown.withLock { $0 = nil }
    await b.supervisor.start()
    await until { b.launcher.count == 2 }
    await b.supervisor.stop()
  }

  /// What was here before a restore is not back in its place: a daemon would begin a new one over it.
  @Test func nothingStartsBeforeTheDataFolderIsWhole() async throws {
    let b = try Bench()
    b.box.mayNotStart.withLock { $0 = "The disk is full." }
    await b.supervisor.start()
    await b.reaches(.waitsForOwner("The disk is full."))
    #expect(b.launcher.count == 0)
    b.box.mayNotStart.withLock { $0 = nil }
    while b.launcher.count == 0 {
      await b.supervisor.start()
      await Task.yield()
    }
    // Before each start, not only the first.
    b.box.mayNotStart.withLock { $0 = "The disk is full." }
    b.launcher.last.end(DaemonExit(code: 1))
    await until { b.clock.waits(1) }
    b.clock.advance(1)
    await b.reaches(.waitsForOwner("The disk is full."))
    #expect(b.launcher.count == 1)
  }

  @Test func whatIsDoneWhileItIsStoppedHasNoDaemonBesideIt() async throws {
    let b = try Bench()
    await b.supervisor.start()
    await b.reaches(.greeted)
    let ran = Mutex(false)
    #expect(try await b.supervisor.whileStopped { ran.withLock { $0 = true } })
    #expect(ran.withLock { $0 } && b.run.records().all.isEmpty)
    #expect(await !b.supervisor.isRunning)
    // One that lives on is never worked beside.
    let other = try Bench(obeys: [], askToEnd: { _ in })
    await other.supervisor.start()
    await other.reaches(.greeted)
    let supervisor = other.supervisor
    let did = await finish(other.clock) {
      try? await supervisor.whileStopped { Issue.record("a daemon is still there") }
    }
    #expect(did == false)
    other.launcher.last.end(DaemonExit(code: nil))
  }

  /// GA-1: a daemon that outlived its Xinu Host still writes there. Nothing is moved under it, and nothing is said to be
  /// in the way that only the owner could clear.
  @Test func besideAnotherWriterNothingIsDoneInTheDataFolder() async throws {
    let b = try Bench()
    let other = try await OtherWriter(in: b.scratch.url)
    let before = try FileManager.default.subpathsOfDirectory(atPath: b.scratch.url.path).sorted()
    await #expect(
      throws: HelperFailure(.conflict, "another Xinu Bot is using this data folder")
    ) {
      _ = try await b.supervisor.whileStopped { try b.scratch.write("restore/aside.json", "{}") }
    }
    #expect(
      try FileManager.default.subpathsOfDirectory(atPath: b.scratch.url.path).sorted() == before)
    // A start ends first what was cut in the middle, and that waits too.
    b.box.mayNotStart.withLock { $0 = "It was moved." }
    await b.supervisor.start()
    await until { b.clock.waits(10) || !b.box.notices.withLock { $0.isEmpty } }
    #expect(await b.supervisor.condition == .busy(.data))
    #expect(b.box.notices.withLock { $0.isEmpty } && b.launcher.count == 0)
    // The other one has ended, and all goes on by itself.
    b.box.mayNotStart.withLock { $0 = nil }
    await other.end()
    b.clock.advance(10)
    while b.launcher.count == 0 {
      await b.supervisor.start()
      await Task.yield()
    }
    await b.reaches(.greeted)
    let ran = Mutex(false)
    #expect(try await b.supervisor.whileStopped { ran.withLock { $0 = true } })
    #expect(ran.withLock { $0 })
    // The daemon takes the same lock, so none is left here.
    let next = try await OtherWriter(in: b.scratch.url)
    await next.end()
  }

  /// The builds are changed by another program, and that takes its time.
  @Test func whileTheBuildsChangeNothingStartsItAndNoRestoreBegins() async throws {
    let b = try Bench()
    let supervisor = b.supervisor
    await supervisor.start()
    await b.reaches(.greeted)
    let did = try await supervisor.whileHeld {
      await supervisor.start()
      let isRunning = await supervisor.isRunning
      let restores = try await supervisor.whileStopped { Issue.record("a restore has begun") }
      let changes = try await supervisor.whileHeld { Issue.record("two changes at once") }
      #expect(!isRunning && !restores && !changes)
    }
    #expect(did && b.launcher.count == 1)
    await supervisor.start()
    await until { b.launcher.count == 2 }
    await #expect(throws: HelperFailure.self) {
      _ = try await supervisor.whileHeld { throw HelperFailure(.toolFailed, "no") }
    }
    await supervisor.start()
    await until { b.launcher.count == 3 }
    await supervisor.stop()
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

  @Test(arguments: [("port_taken", HeldBy.port), ("writer_taken", .data)])
  func whatAnotherProgramHoldsIsNotCounted(reason: String, what: HeldBy) async throws {
    let b = try Bench(greets: false)
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    let failure = DaemonExit.Failure(step: "a", message: "b", reason: reason)
    for n in 1...12 {
      await until { launcher.count == n }
      launcher.last.end(DaemonExit(code: 75, failure: failure))
      await b.reaches(.busy(what))
      await until { clock.waits(10) }
      clock.advance(10)
    }
    await until { launcher.count == 13 }
    #expect(b.box.notices.withLock { $0.isEmpty })
    await b.supervisor.stop()
  }

  @Test func aDaemonThatEndsBeforeItIsSeenStillSaysWhy() async throws {
    let b = try Bench(greets: false)
    let failure = DaemonExit.Failure(step: "a", message: "b", reason: "port_taken")
    b.launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 75, failure: failure) }
    await b.supervisor.start()
    await b.reaches(.busy(.port))
    await b.supervisor.stop()
  }

  @Test func onlyATakenPortAsksForAnotherOne() {
    #expect(HeldBy.port.sentence.contains("Port -int"))
    #expect(HeldBy.data.sentence == "Another Xinu Bot is using this data folder.")
  }

  @Test func betweenTwoStartsItIsNotRunning() async throws {
    let b = try Bench()
    await b.supervisor.start()
    await b.reaches(.greeted)
    b.launcher.last.end(DaemonExit(code: 1))
    await b.reaches(.retrying)
    await b.supervisor.stop()
  }

  @Test func whatStopCouldNotFindDoesNotRun() async throws {
    // Xinu Host itself is not written down: nothing starts.
    let first = try Bench()
    first.box.unrecorded.withLock { $0 = .unseen }
    await first.supervisor.start()
    await first.reaches(.retrying)
    #expect(first.launcher.count == 0)
    await first.supervisor.stop()
    // The kernel does not say when the daemon began: it is ended at once.
    let second = try Bench(greets: false)
    second.launcher.table.blind.withLock { $0.pids = [100_000] }
    await second.supervisor.start()
    await second.reaches(.retrying)
    #expect(second.launcher.last.signals == [SIGKILL])
    await second.supervisor.stop()
  }

  @Test func theRecordOfAGroupOutlivesItsLeader() async throws {
    let b = try Bench()
    let (launcher, clock) = (b.launcher, b.clock)
    await b.supervisor.start()
    await b.reaches(.greeted)
    launcher.table.rows.withLock { $0[7] = .init(start: 2, group: 100_000, obeys: [SIGKILL]) }
    launcher.last.end(DaemonExit(code: 1))
    await b.reaches(.retrying)
    #expect(b.run.records().all.map(\.pid) == [100_000])
    await b.supervisor.stop()
    // A later Stop finds the child through it.
    let stop = StopCore(
      run: b.run, labels: ["our.job"], app: "/A.app", launchd: StubLaunchd(), table: launcher.table,
      clock: clock)
    #expect(await finish(clock) { await stop.stop() }.isStopped)
    #expect(launcher.table.rows.withLock { $0.isEmpty })
    #expect(b.run.records().all.isEmpty)
  }

  @Test func aDaemonThatCannotBeEndedIsSaidAndKeepsItsRecord() async throws {
    let b = try Bench(obeys: [], askToEnd: { _ in })
    await b.supervisor.start()
    await b.reaches(.greeted)
    let supervisor = b.supervisor
    await finish(b.clock) { await supervisor.stop() }
    #expect(await supervisor.condition == .down("Xinu Bot could not be ended."))
    #expect(b.run.records().all.count == 1)
    // Nothing starts beside it.
    await supervisor.start()
    #expect(b.launcher.count == 1)
    b.launcher.last.end(DaemonExit(code: nil))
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
    await b.reaches(.greeted)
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
    await b.reaches(.greeted)
    #expect(b.run.records().all.map(\.role) == ["daemon"])
    await b.supervisor.stop()
    #expect(await b.supervisor.condition == .stopped)
    #expect(b.launcher.last.signals.isEmpty)
    #expect(b.launcher.count == 1)
    #expect(b.run.records().all.isEmpty)
  }

  @Test func aDaemonThatHangsIsEnded() async throws {
    let b = try Bench(obeys: [SIGKILL], askToEnd: { _ in })
    let clock = b.clock
    await b.supervisor.start()
    await b.reaches(.greeted)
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

  /// `watch.replace`: the order of a Stop, and then the start that follows a fall.
  @Test func aDaemonThatIsReplacedEndsInOrderAndTheNextOneStarts() async throws {
    let b = try Bench(obeys: [SIGKILL], askToEnd: { _ in })
    let (clock, launcher) = (b.clock, b.launcher)
    await b.supervisor.start()
    await b.reaches(.greeted)
    let pid = try #require(await b.supervisor.pid)
    // Another one than was meant is left alone.
    await b.supervisor.replace(pid + 1)
    #expect(launcher.last.signals.isEmpty)
    let work = Task { await b.supervisor.replace(pid) }
    await until { clock.waits(10) }
    clock.advance(10)
    await until { launcher.last.signals == [SIGTERM] && clock.waits(3) }
    clock.advance(3)
    await work.value
    await until { clock.waits(1) }
    clock.advance(1)
    await until { launcher.count == 2 }
    launcher.last.end(DaemonExit(code: 0))
    await b.supervisor.stop()
  }

  @Test func aDaemonWithoutItsChannelIsEnded() async throws {
    let b = try Bench()
    let clock = b.clock
    await b.supervisor.start()
    await b.reaches(.greeted)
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
    await b.reaches(.greeted)
    await b.supervisor.stop()
  }
}
