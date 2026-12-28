import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

final class StubPlacer: Placing {
  let now = Mutex(Placement(.none))
  let calls = Mutex<[String]>([])
  let fails = Mutex<PlaceFault?>(nil)
  private func call(_ name: String) throws {
    calls.withLock { $0.append(name) }
    if let why = fails.withLock({ $0 }) { throw why }
  }
  func placement() async throws -> Placement { now.withLock { $0 } }
  func stage(_ release: ReleaseEntry, image: FileHandle) async throws {}
  func place(_ digest: String) async throws { try call("place \(digest)") }
  func back(to version: String) async throws { try call("back \(version)") }
  func again(_ version: String) async throws { try call("again \(version)") }
  func rests(_ version: String) async throws { try call("rests \(version)") }
  func alive(_ version: String) async throws { try call("alive \(version)") }
  func good(_ version: String) async throws { try call("good \(version)") }
  func failed(_ version: String, _ why: PlaceFault) async throws {
    try call("failed \(version) \(why.rawValue)")
  }
}

@Suite("build-switch", .timeLimit(.minutes(5))) struct BuildSwitchTests {
  private static func status(_ update: String) -> String {
    #"{"serving":true,"port":1,"paused":false,"epoch":4,"counts":{},"components":[{"component":"update","state":"\#(update)"}]}"#
  }
  private final class Left: Sendable { let count = Mutex(0) }

  private func builds(
    _ bench: HostBench, _ placer: StubPlacer, _ left: Left, version: String = "1.1.0",
    wayBack: BuildSwitch.WayBack = .free
  ) -> BuildSwitch {
    BuildSwitch(
      core: bench.core, placer: placer, clock: bench.clock, version: version,
      wayBack: { wayBack },
      leave: { left.count.withLock { $0 += 1 } })
  }

  @Test func theDaemonEndsBeforeItsFilesChangeAndComesBackWhenNothingDid() async throws {
    let bench = try HostBench(StubLauncher())
    let (placer, left) = (StubPlacer(), Left())
    let builds = builds(bench, placer, left)
    let launcher = try #require(bench.launcher as? StubLauncher)
    await bench.core.begin()
    while launcher.count == 0 { await Task.yield() }
    placer.fails.withLock { $0 = .notPlaced }
    await finish(bench.clock) { await builds.make(.place(digest: "d")) }
    #expect(placer.calls.withLock { $0 } == ["place d"])
    #expect(left.count.withLock { $0 } == 0)
    while launcher.count < 2 { await Task.yield() }
    placer.fails.withLock { $0 = nil }
    await finish(bench.clock) { await builds.make(.back(version: "1.0.0")) }
    #expect(placer.calls.withLock { $0.last } == "back 1.0.0")
    #expect(left.count.withLock { $0 } == 1)
    #expect(await bench.core.supervisor.condition == .stopped)
  }

  /// The desk has said yes, and the Mac slept while the daemon ended.
  @Test func aBuildForTheNightIsNotPutInPlaceAfterIt() async throws {
    let bench = try HostBench(StubLauncher())
    let (placer, left) = (StubPlacer(), Left())
    let builds = builds(bench, placer, left)
    let launcher = try #require(bench.launcher as? StubLauncher)
    await bench.core.begin()
    while launcher.count == 0 { await Task.yield() }
    let now = bench.clock.millis()
    await finish(bench.clock) { await builds.make(.place(digest: "d", until: now)) }
    #expect(placer.calls.withLock { $0.isEmpty })
    try #require(left.count.withLock { $0 } == 0)
    // The daemon that ended for it comes back.
    while launcher.count < 2 { await Task.yield() }
    let later = now + 24 * 60 * 60 * 1000
    await finish(bench.clock) { await builds.make(.place(digest: "d", until: later)) }
    #expect(placer.calls.withLock { $0 } == ["place d"])
    #expect(left.count.withLock { $0 } == 1)
  }

  /// Judges until this was called, or the judge has nothing more to say.
  private func judge(
    _ bench: HostBench, _ builds: BuildSwitch, _ placer: StubPlacer, until last: String? = nil
  )
    async
  {
    let task = Task { await builds.judge() }
    let clock = bench.clock
    let isOver = Mutex(false)
    let end = Task {
      await task.value
      isOver.withLock { $0 = true }
    }
    while !isOver.withLock({ $0 }), last == nil || placer.calls.withLock({ $0.last }) != last {
      if clock.sleepers > 0 { clock.advance(0.11) }
      try? await Task.sleep(for: .milliseconds(2))
    }
    task.cancel()
    await end.value
  }
  private static let watched = Placement(
    .watching, from: "1.0.0", to: "1.1.0", previous: "1.0.0", awaits: "1.1.0")

  @Test func aNewBuildIsGoodOnlyWhenItsTrialIsOver() async throws {
    let bench = try HostBench(
      serving([
        Self.status("starting"), Self.status("trial"), Self.status("trial"), Self.status("ok"),
      ]))
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = Self.watched }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    await bench.running()
    await judge(bench, builds, placer, until: "good 1.1.0")
    let calls = placer.calls.withLock { $0 }
    #expect(calls.first == "alive 1.1.0")
    #expect(calls.dropLast().allSatisfy { $0 == "alive 1.1.0" })
    #expect(left.count.withLock { $0 } == 0)
    await finish(bench.clock) { await bench.core.end() }
  }

  @Test func aNewBuildWithAPartThatIsOffIsLeft() async throws {
    let bench = try HostBench(serving([Self.status("failed")]))
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = Self.watched }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    await bench.running()
    await judge(bench, builds, placer)
    #expect(placer.calls.withLock { $0 } == ["failed 1.1.0 not_good"])
    #expect(left.count.withLock { $0 } == 1)
  }

  /// Also while a second update lies ready, and after one that was not put in place (AP-15).
  @Test(
    arguments: [
      Placement(.good, from: "1.0.0", to: "1.1.0", previous: "1.0.0"),
      Placement(.staged, from: "1.1.0", to: "1.2.0", previous: "1.0.0"),
      Placement(.good, from: "1.1.0", to: "1.2.0", reason: .notPlaced, previous: "1.0.0"),
    ], [true, false])
  func aBuildThatWasGoodAndFallsAgainAndAgainIsLeftWhileThereIsAWayBack(
    now: Placement, isKept: Bool
  ) async throws {
    let launcher = StubLauncher()
    launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 1) }
    let bench = try HostBench(launcher, table: launcher.table)
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = now }
    let builds = builds(bench, placer, left, wayBack: isKept ? .free : .none)
    await bench.core.begin()
    let task = Task { await builds.judge() }
    await finish(bench.clock) {
      if isKept { return await task.value }
      while launcher.rescues.withLock({ !$0.contains(true) }) { await Task.yield() }
    }
    #expect(placer.calls.withLock { $0 } == (isKept ? ["failed 1.1.0 not_good"] : []))
    #expect(left.count.withLock { $0 } == (isKept ? 1 : 0))
    task.cancel()
    await finish(bench.clock) { await bench.core.end() }
  }

  // MARK: The way back that costs the owner data is the last step (UP-13)

  @Test func aGoodBuildWhoseWayBackCostsDataGivesWayOnlyWhenItFellTooOftenTwice() async throws {
    let launcher = StubLauncher()
    launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 1) }
    let bench = try HostBench(launcher, table: launcher.table)
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = .init(.good, from: "1.0.0", to: "2.0.0", previous: "1.0.0") }
    let builds = builds(bench, placer, left, version: "2.0.0", wayBack: .costsData)
    await bench.core.begin()
    let began = bench.clock.now()
    await finish(bench.clock) { await builds.judge() }
    #expect(placer.calls.withLock { $0 } == ["failed 2.0.0 not_good"])
    #expect(left.count.withLock { $0 } == 1)
    // Five starts, ten minutes in which it says what is wrong, and five more.
    #expect(launcher.rescues.withLock { $0.filter { !$0 }.count } == 2 * Supervisor.mostStarts)
    #expect(launcher.rescues.withLock { $0.contains(true) })
    #expect(bench.clock.now().timeIntervalSince(began) >= Supervisor.rescueLasts)
  }

  @Test func aGoodBuildThatFellForAPassingReasonComesBackByItself() async throws {
    let launcher = StubLauncher()
    launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 1) }
    let bench = try HostBench(launcher, table: launcher.table)
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = .init(.good, from: "1.0.0", to: "2.0.0", previous: "1.0.0") }
    let builds = builds(bench, placer, left, version: "2.0.0", wayBack: .costsData)
    await bench.core.begin()
    let task = Task { await builds.judge() }
    let isLeft = { @Sendable in left.count.withLock { $0 } > 0 }
    await finish(bench.clock) {
      while !launcher.rescues.withLock({ $0.contains(true) }), !isLeft() { await Task.yield() }
      launcher.endsAtOnce.withLock { $0 = nil }
      while launcher.rescues.withLock({ $0.last }) == true, !isLeft() {
        await Task.yield()
      }
    }
    #expect(placer.calls.withLock { $0.isEmpty })
    #expect(!isLeft())
    task.cancel()
    await finish(bench.clock) { await bench.core.end() }
  }

  @Test func whatAWayBackCostsStandsInTheFileOfTheDaemon() throws {
    let scratch = try Scratch()
    let file = scratch.url.appending(path: "kept.json")
    let says = { (text: String) in
      try Data(text.utf8).write(to: file)
      return BuildSwitch.WayBack(file)
    }
    #expect(BuildSwitch.WayBack(file) == .none)
    #expect(try says(#"{"v":1,"newSchema":false}"#) == .free)
    #expect(try says(#"{"v":1,"newSchema":true}"#) == .costsData)
    // Whoever does not know what it costs takes the dear way last.
    #expect(try says(#"{"v":1}"#) == .costsData)
  }

  @Test func aQuitIsToldAndTheNewerBuildCanBeTriedAgain() async throws {
    let bench = try HostBench(StubLauncher())
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = Self.watched }
    let builds = builds(bench, placer, left)
    await builds.rests()
    #expect(placer.calls.withLock { $0 } == ["rests 1.1.0"])
    await finish(bench.clock) { await builds.make(.again(version: "1.2.0")) }
    #expect(placer.calls.withLock { $0.last } == "again 1.2.0")
    #expect(left.count.withLock { $0 } == 1)
  }

  @Test func whenNobodyPutsTheOtherOneThereThisOneGoesOnAndSaysWhatIsWrong() async throws {
    let launcher = StubLauncher()
    launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 1) }
    let bench = try HostBench(launcher, table: launcher.table)
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = Self.watched }
    placer.fails.withLock { $0 = .notPlaced }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    let task = Task { await builds.judge() }
    await finish(bench.clock) {
      while launcher.rescues.withLock({ $0.filter { $0 }.count }) < 3 { await Task.yield() }
    }
    #expect(placer.calls.withLock { $0.count } > 1)
    #expect(left.count.withLock { $0 } == 0)
    task.cancel()
    await finish(bench.clock) { await bench.core.end() }
  }

  @Test func theBuildThatIsBackHasTimeForItsData() async throws {
    // It greets, and says nothing while it puts the data back. Then it waits for the owner.
    let bench = try HostBench(serving([Self.status("starting"), Self.status("waits_for_owner")]))
    let placer = StubPlacer()
    placer.now.withLock {
      $0 = .init(.returned, from: "1.0.0", to: "1.1.0", reason: .notGood, awaits: "1.0.0")
    }
    let builds = builds(bench, placer, Left(), version: "1.0.0")
    await bench.core.begin()
    await bench.running()
    await judge(bench, builds, placer, until: "alive 1.0.0")
    #expect(placer.calls.withLock { $0 } == ["alive 1.0.0"])
    await finish(bench.clock) { await bench.core.end() }
  }

  @Test func inARescueNobodyIsPutBackFromHere() async throws {
    let launcher = StubLauncher()
    launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 1) }
    let bench = try HostBench(launcher, table: launcher.table)
    let placer = StubPlacer()
    placer.now.withLock { $0 = .init(.rescue, from: "1.0.0", to: "1.1.0", awaits: "1.1.0") }
    let builds = builds(bench, placer, Left())
    await bench.core.begin()
    let task = Task { await builds.judge() }
    await finish(bench.clock) {
      while launcher.rescues.withLock({ $0.filter { $0 }.count }) < 3 { await Task.yield() }
    }
    #expect(placer.calls.withLock { $0.isEmpty })
    task.cancel()
    await finish(bench.clock) { await bench.core.end() }
  }

  @Test func aBuildThatWasNotJustPutInPlaceIsNotJudged() async throws {
    let bench = try HostBench(StubLauncher())
    let placer = StubPlacer()
    for now in [
      Placement(.none), .init(.back, from: "1.1.0", to: "1.2.0"),
      .init(.good, from: "1.0.0", to: "1.1.0"),
      .init(.watching, from: "1.1.0", to: "1.2.0", awaits: "1.2.0"),
    ] {
      placer.now.withLock { $0 = now }
      await builds(bench, placer, Left()).judge()
    }
    #expect(placer.calls.withLock { $0.isEmpty })
  }

  // MARK: A restore is no bad build (BR-10)

  @Test func noBuildIsPutInPlaceInTheMiddleOfARestore() async throws {
    let isUnderWay = Mutex(true)
    let bench = try HostBench(
      StubLauncher(), restore: .init(isUnderWay: { isUnderWay.withLock { $0 } }))
    let (placer, left) = (StubPlacer(), Left())
    let builds = builds(bench, placer, left)
    let launcher = try #require(bench.launcher as? StubLauncher)
    await bench.core.begin()
    while launcher.count == 0 { await Task.yield() }
    await finish(bench.clock) { await builds.make(.place(digest: "d")) }
    #expect(placer.calls.withLock { $0.isEmpty })
    try #require(left.count.withLock { $0 } == 0)
    // The daemon that ended for it comes back.
    while launcher.count < 2 { await Task.yield() }
    isUnderWay.withLock { $0 = false }
    await finish(bench.clock) { await builds.make(.place(digest: "d")) }
    #expect(placer.calls.withLock { $0 } == ["place d"])
    #expect(left.count.withLock { $0 } == 1)
  }

  @Test func aFallInTheMiddleOfARestoreIsNoFaultOfTheBuild() async throws {
    let isUnderWay = Mutex(true)
    let launcher = StubLauncher()
    launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 1) }
    let bench = try HostBench(
      launcher, table: launcher.table, restore: .init(isUnderWay: { isUnderWay.withLock { $0 } }))
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = Self.watched }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    let task = Task { await builds.judge() }
    let isLeft = { @Sendable in left.count.withLock { $0 } > 0 }
    await finish(bench.clock) {
      while launcher.rescues.withLock({ $0.filter { $0 }.count }) < 3, !isLeft() {
        await Task.yield()
      }
    }
    // Its time does not run out either: the one who counts it hears that it is there.
    #expect(placer.calls.withLock { !$0.isEmpty && $0.allSatisfy { $0 == "alive 1.1.0" } })
    #expect(!isLeft())
    // Without a restore the same end is a fault.
    isUnderWay.withLock { $0 = false }
    await finish(bench.clock) { await task.value }
    #expect(placer.calls.withLock { $0.last } == "failed 1.1.0 not_good")
    #expect(isLeft())
  }

  @Test(arguments: [true, false])
  func aBuildWhoseDaemonWaitsForTheOwnerIsNoBadBuild(isNew: Bool) async throws {
    let launcher = StubLauncher()
    let bench = try HostBench(launcher, restore: .init(beforeStart: { "The disk is full." }))
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock {
      $0 = isNew ? Self.watched : .init(.good, from: "1.0.0", to: "1.1.0", previous: "1.0.0")
    }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    let task = Task { await builds.judge() }
    let (clock, began) = (bench.clock, bench.clock.now())
    await finish(clock) {
      while clock.now().timeIntervalSince(began) < 180 { await Task.yield() }
    }
    // Two silent minutes would end a new one.
    let calls = placer.calls.withLock { $0 }
    #expect(calls.isEmpty != isNew && calls.allSatisfy { $0 == "alive 1.1.0" })
    #expect(left.count.withLock { $0 } == 0 && launcher.count == 0)
    task.cancel()
    await finish(clock) { await bench.core.end() }
  }

  @Test func onlyADaemonThatFellTooOftenOrIsNotOursIsAFault() {
    let view = { (state: HostState) in HostView(state: state, status: nil, inputs: HealthInputs()) }
    for state in [HostState.down("x"), .notOurs] {
      #expect(BuildSwitch.verdict(view(state)) == .failed)
    }
    for state in [
      HostState.starting, .retrying, .busy(.port), .silent, .stopped, .serving, .restoring,
    ] {
      #expect(BuildSwitch.verdict(view(state)) == .open)
    }
    #expect(BuildSwitch.verdict(view(.waitsForOwner("x"))) == .alive)
  }
}
