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

  private func builds(_ bench: HostBench, _ placer: StubPlacer, _ left: Left) -> BuildSwitch {
    BuildSwitch(
      core: bench.core, placer: placer, clock: bench.clock, version: "1.1.0",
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

  @Test func aNewBuildIsGoodWhenItServesAndItsPartsAreWell() async throws {
    let bench = try HostBench(serving([Self.status("starting"), Self.status("ok")]))
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = .init(.watching, from: "1.0.0", to: "1.1.0") }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    await bench.running()
    await finish(bench.clock) { await builds.judge() }
    #expect(placer.calls.withLock { $0 } == ["good 1.1.0"])
    #expect(left.count.withLock { $0 } == 0)
    await finish(bench.clock) { await bench.core.end() }
  }

  @Test func aNewBuildWithAPartThatIsOffIsLeft() async throws {
    let bench = try HostBench(serving([Self.status("failed")]))
    let (placer, left) = (StubPlacer(), Left())
    placer.now.withLock { $0 = .init(.watching, from: "1.0.0", to: "1.1.0") }
    let builds = builds(bench, placer, left)
    await bench.core.begin()
    await bench.running()
    await finish(bench.clock) { await builds.judge() }
    #expect(placer.calls.withLock { $0 } == ["failed 1.1.0 not_good"])
    #expect(left.count.withLock { $0 } == 1)
  }

  @Test func aBuildThatWasNotJustPutInPlaceIsNotJudged() async throws {
    let bench = try HostBench(StubLauncher())
    let placer = StubPlacer()
    for now in [
      Placement(.none), .init(.good, from: "1.0.0", to: "1.1.0"),
      .init(.watching, from: "1.1.0", to: "1.2.0"),
    ] {
      placer.now.withLock { $0 = now }
      await builds(bench, placer, Left()).judge()
    }
    #expect(placer.calls.withLock { $0.isEmpty })
  }

  @Test func onlyADaemonThatFellTooOftenOrIsNotOursIsAFault() {
    let view = { (state: HostState) in HostView(state: state, status: nil, inputs: HealthInputs()) }
    for state in [HostState.down("x"), .notOurs] {
      #expect(BuildSwitch.verdict(view(state)) == .failed)
    }
    for state in [HostState.starting, .retrying, .busy(.port), .silent, .stopped, .serving] {
      #expect(BuildSwitch.verdict(view(state)) == .open)
    }
  }
}
