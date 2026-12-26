import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

private struct Bench {
  static let word = String(repeating: "w", count: 43)
  let clock = TestClock()
  let launcher: StubLauncher
  let scratch: Scratch
  let run: RunFolder
  let doors: [Door]
  let keeper: NearKeeper
  let now = Now()
  final class Now: Sendable {
    let isOurs = Mutex(true)
    let isBuilt = Mutex(true)
  }

  init(obeys: Set<Int32> = [SIGTERM, SIGKILL]) throws {
    launcher = StubLauncher(obeys: obeys)
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    let run = run
    doors = try NearKeeper.slots.map { try Door(run, "near\($0).sock") }
    let (data, now) = (scratch.url, now)
    var parts = NearKeeper.Parts(
      plan: { port in
        now.isBuilt.withLock { $0 }
          ? LaunchPlan(near: ["/bin/x", String(port)], profile: "(version 1)", data: data) : nil
      }, isOurs: { now.isOurs.withLock { $0 } }, run: run, table: launcher.table, clock: clock,
      log: { _ in })
    parts.launcher = launcher
    keeper = NearKeeper(parts)
  }

  func start(_ slot: Int, _ port: Int = 80) async throws {
    let asked = NearStartParams(slot: slot, port: port, word: Self.word)
    let done = try await keeper.handle(.nearStart, jsonValue(asked))
    #expect(done == .object(["ok": .bool(true)]))
  }
  func fault(_ work: () async throws -> Void) async -> ErrorCode? {
    do { try await work() } catch { return (error as? HelperFailure)?.code }
    return nil
  }
  var made: [StubDaemon] { launcher.made.withLock { $0 } }
  var roles: [String] { run.records().all.map(\.role) }
}

private func text(_ line: Data?) -> String? { line.map { String(decoding: $0, as: UTF8.self) } }
private func waysOut(_ all: [String]?) -> JSONValue {
  .object(["waysOut": all.map { .array($0.map { .string($0) }) } ?? .null])
}
private func value(_ line: Data?) throws -> JSONValue {
  try JSONDecoder().decode(JSONValue.self, from: #require(line))
}

@Suite("near.keeper") struct NearKeeperTests {
  @Test func eachDeviceHasAProgramOfItsOwnInASlotOfItsOwn() async throws {
    let b = try Bench()
    try await b.start(1, 80)
    try await b.start(4, 8080)
    let given = b.launcher.houses.withLock { $0 }
    #expect(given.map { $0.plan.arguments.last } == ["80", "8080"])
    #expect(b.roles == ["near", "near"])
    for (door, one) in zip([b.doors[0], b.doors[3]], given) {
      let daemon = door.next()
      var lines = daemon.lines.makeAsyncIterator()
      #expect(text(await lines.next()) == Bench.word)
      one.daemon.send(Data("ready".utf8))
      #expect(text(await lines.next()) == "ready")
    }
    try await b.keeper.stop(1)
    await until { b.roles.count == 1 }
    #expect(b.made.map(\.signals) == [[SIGTERM], []])
    // Nothing runs there any more, and that is fine.
    let done = try await b.keeper.handle(.nearStop, jsonValue(NearStopParams(slot: 1)))
    #expect(done == .object(["ok": .bool(true)]))
    try await b.keeper.stop(2)
    await b.keeper.stop()
    await until { b.roles.isEmpty }
  }

  @Test func itRunsInsideItsProfileAndIsToldNothingOfThisMac() {
    let data = URL(filePath: "/tmp/x", directoryHint: .isDirectory)
    let plan = NearSandbox.plan(node: "/n/node", script: "/n/xinu-near.mjs", port: 81, data: data)
    #expect(plan.program == "/usr/bin/sandbox-exec" && plan.environment.isEmpty)
    #expect(plan.keepsResponsibility)
    #expect(
      plan.arguments.suffix(5)
        == ["/n/node", "--disable-sigusr1", "/n/xinu-near.mjs", "--port", "81"])
    #expect(plan.arguments.first == "-p" && plan.arguments.count == 7)
  }

  @Test func whatRunsInASlotEndsBeforeTheNextOneBegins() async throws {
    // It hears a KILL alone.
    let b = try Bench(obeys: [SIGKILL])
    try await b.start(1)
    try await b.start(2)
    let next = Task { try await b.start(1, 81) }
    await until { b.clock.waits(NearKeeper.orderly) }
    #expect(b.made.map(\.signals) == [[SIGTERM], []])
    b.clock.advance(NearKeeper.orderly)
    try await next.value
    #expect(b.made.map(\.signals) == [[SIGTERM, SIGKILL], [], []])

    // One that nothing ends keeps its record, and the next start there is refused. The other slots go on.
    let c = try Bench(obeys: [])
    try await c.start(1)
    let refused = Task { await c.fault { try await c.start(1) } }
    await until { c.clock.waits(NearKeeper.orderly) }
    try await c.start(2)
    c.clock.advance(NearKeeper.orderly)
    await until { c.clock.waits(NearKeeper.afterKill) }
    c.clock.advance(NearKeeper.afterKill)
    #expect(await refused.value == .conflict)
    #expect(c.made.count == 2 && c.roles == ["near", "near"])
    for one in b.made + c.made { one.end(DaemonExit(code: nil)) }
  }

  @Test func allOfThemEndAtTheSameTime() async throws {
    let b = try Bench(obeys: [SIGKILL])
    for slot in NearKeeper.slots { try await b.start(slot) }
    let ending = Task { await b.keeper.stop() }
    await until { b.made.allSatisfy { $0.signals == [SIGTERM] } }
    await until { b.clock.sleepers == NearKeeper.slots.count }
    b.clock.advance(NearKeeper.orderly)
    await ending.value
    #expect(b.made.count == 4 && b.made.allSatisfy { $0.signals == [SIGTERM, SIGKILL] })
    await until { b.roles.isEmpty }
  }

  @Test func whatMayNotStartDoesNotStart() async throws {
    let b = try Bench()
    try await b.start(1)
    b.now.isBuilt.withLock { $0 = false }
    #expect(await b.fault { try await b.start(1) } == .unsupported)
    #expect(b.made.map(\.signals) == [[]], "refused before anything ended")
    #expect(await b.fault { try await b.keeper.stop(3) } == nil)
    b.now.isBuilt.withLock { $0 = true }
    for (slot, port) in [(0, 80), (5, 80), (2, 0), (2, 65_536)] {
      #expect(
        await b.fault { try await b.start(slot, port) } == .invalidArgument, "\(slot) \(port)")
    }
    #expect(await b.fault { try await b.keeper.stop(5) } == .invalidArgument)
    b.now.isOurs.withLock { $0 = false }
    #expect(await b.fault { try await b.start(2) } == .toolFailed)
    b.now.isOurs.withLock { $0 = true }
    try b.run.markStopped()
    #expect(await b.fault { try await b.start(2) } == .conflict)
    #expect(b.launcher.count == 1)
    await b.keeper.stop()
  }

  @Test func withoutADaemonThatWaitsNothingStarts() async throws {
    let scratch = try Scratch()
    let launcher = StubLauncher()
    var parts = NearKeeper.Parts(
      plan: { _ in LaunchPlan(near: ["/bin/x"], profile: "(version 1)", data: scratch.url) },
      isOurs: { true }, run: RunFolder(data: scratch.url), table: launcher.table,
      clock: TestClock(), log: { _ in })
    parts.launcher = launcher
    let keeper = NearKeeper(parts)
    await #expect(throws: HelperFailure.self) {
      try await keeper.start(1, word: Bench.word, port: 80)
    }
    #expect(launcher.count == 0)
  }

  @Test func eachHearsTheWaysOutAndNothingElse() async throws {
    let b = try Bench()
    try await b.start(1)
    var first = b.made[0].far.lines.makeAsyncIterator()
    // Before anybody has looked it is not known, and that is said as such.
    #expect(try value(await first.next()) == waysOut(nil))
    // It asks for a key as `xinu-house` does, and gets no answer: the next line is of the network again.
    b.made[0].far.send(Data(#"{"id":1,"op":"read","name":"house.fabric"}"#.utf8))
    let all = ["192.0.2.1", "fe80::1%en0"]
    await b.keeper.leaves(by: all)
    #expect(try value(await first.next()) == waysOut(all))
    try await b.start(2)
    var second = b.made[1].far.lines.makeAsyncIterator()
    #expect(try value(await second.next()) == waysOut(all))
    // The same again is no news.
    await b.keeper.leaves(by: all)
    await b.keeper.leaves(by: [])
    #expect(try value(await first.next()) == waysOut([]))
    #expect(try value(await second.next()) == waysOut([]))
    await b.keeper.stop()
  }

  @Test func oneThatFellIsNotStartedAgainByItself() async throws {
    let b = try Bench()
    try await b.start(1)
    b.made[0].end(DaemonExit(code: 0))
    await until { b.roles.isEmpty }
    #expect(b.launcher.count == 1 && b.clock.sleepers == 0)
    try await b.start(1)
    #expect(b.launcher.count == 2)
    await b.keeper.stop()
  }
}
