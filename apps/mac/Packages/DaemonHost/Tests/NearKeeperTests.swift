import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

private struct Bench {
  static let word = String(repeating: "w", count: 43)
  static let mark = String(repeating: "m", count: 43)
  static let other = String(repeating: "o", count: 43)
  let clock = TestClock()
  let launcher: StubLauncher
  let scratch: Scratch
  let run: RunFolder
  let doors: [Door]
  let keeper: NearKeeper
  let now = Now()
  final class Now: Sendable {
    let isOurs = Mutex(true)
    let checks = Mutex(0)
    let isBuilt = Mutex(true)
    let network = Mutex(NetworkNow(mark: Bench.mark))
  }

  init(obeys: Set<Int32> = [SIGTERM, SIGKILL]) async throws {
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
      },
      isOurs: {
        now.checks.withLock { $0 += 1 }
        return now.isOurs.withLock { $0 }
      }, run: run, table: launcher.table, clock: clock,
      network: { now.network.withLock { $0 } }, log: { _ in })
    parts.launcher = launcher
    keeper = NearKeeper(parts)
    // The doors lie in this process, so this process is the daemon.
    await keeper.serves(getpid())
  }

  /// The network says something new, and the keeper is told that it did.
  func network(_ now: NetworkNow) async {
    self.now.network.withLock { $0 = now }
    await keeper.moved()
  }
  func start(_ slot: Int, _ port: Int = 80, in mark: String = Self.mark) async throws {
    let asked = NearStartParams(slot: slot, port: port, word: Self.word, mark: mark)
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
  try JSONDecoder().decode(JSONValue.self, from: try #require(line))
}

@Suite("near.keeper", .timeLimit(.minutes(1))) struct NearKeeperTests {
  @Test func aConnectionBelongsToOneStartAndOneRequest() async throws {
    let b = try await Bench()
    try await b.start(1)
    func connect(_ word: String) async throws -> JSONValue {
      let q = NearConnectParams(
        slot: 1, word: word, id: 1, address: "192.0.2.8", interface: "en0",
        by: Int(Date.now.timeIntervalSince1970 * 1000) + 5000)
      return try await b.keeper.handle(.nearConnect, jsonValue(q))
    }
    #expect(await b.fault { _ = try await connect(Bench.other) } == .conflict)
    #expect(try await connect(Bench.word) == .object(["state": .string("ways_unknown")]))
    #expect(await b.fault { _ = try await connect(Bench.word) } == .conflict)
    await b.keeper.stop()
  }

  @Test func eachDeviceHasAProgramOfItsOwnInASlotOfItsOwn() async throws {
    let b = try await Bench()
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
    #expect(plan.program == "/usr/bin/sandbox-exec" && plan.environment == ["NODE_CHANNEL_FD": "4"])
    #expect(plan.keepsResponsibility)
    #expect(
      plan.arguments.suffix(5)
        == ["/n/node", "--disable-sigusr1", "/n/xinu-near.mjs", "--port", "81"])
    #expect(plan.arguments.first == "-p" && plan.arguments.count == 7)
  }

  @Test func whatRunsInASlotEndsBeforeTheNextOneBegins() async throws {
    // It hears a KILL alone.
    let b = try await Bench(obeys: [SIGKILL])
    try await b.start(1)
    try await b.start(2)
    let next = Task { try await b.start(1, 81) }
    await until { b.clock.waits(NearKeeper.orderly) }
    #expect(b.made.map(\.signals) == [[SIGTERM], []])
    b.clock.advance(NearKeeper.orderly)
    try await next.value
    #expect(b.made.map(\.signals) == [[SIGTERM, SIGKILL], [], []])

    // One that nothing ends keeps its record, and the next start there is refused. The other slots go on.
    let c = try await Bench(obeys: [])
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
    let b = try await Bench(obeys: [SIGKILL])
    for slot in NearKeeper.slots { try await b.start(slot) }
    let ending = Task { await b.keeper.stop() }
    await until { b.made.allSatisfy { $0.signals == [SIGTERM] } }
    await until { b.clock.sleepers == 2 * NearKeeper.slots.count }
    b.clock.advance(NearKeeper.orderly)
    await ending.value
    #expect(b.made.count == 4 && b.made.allSatisfy { $0.signals == [SIGTERM, SIGKILL] })
    await until { b.roles.isEmpty }
  }

  @Test func whatMayNotStartDoesNotStart() async throws {
    let b = try await Bench()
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

  /// It reads every file of the app, and what counts is how they are when the program starts.
  @Test func theSignatureIsCheckedOnceForEachStart() async throws {
    let b = try await Bench(obeys: [SIGKILL])
    let checks = { b.now.checks.withLock { $0 } }
    try await b.start(1)
    #expect(checks() == 1)
    let next = Task { await b.fault { try await b.start(1) } }
    await until { b.clock.waits(NearKeeper.orderly) }
    #expect(checks() == 1, "the one before has not ended")
    b.now.isOurs.withLock { $0 = false }
    b.clock.advance(NearKeeper.orderly)
    #expect(await next.value == .toolFailed)
    #expect(checks() == 2 && b.launcher.count == 1)
    // What is refused for another reason costs no check.
    #expect(await b.fault { try await b.start(1, in: Bench.other) } == .conflict)
    #expect(checks() == 2)
  }

  @Test func withoutADaemonThatWaitsNothingStarts() async throws {
    let scratch = try Scratch()
    let launcher = StubLauncher()
    var parts = NearKeeper.Parts(
      plan: { _ in LaunchPlan(near: ["/bin/x"], profile: "(version 1)", data: scratch.url) },
      isOurs: { true }, run: RunFolder(data: scratch.url), table: launcher.table,
      clock: TestClock(), network: { NetworkNow(mark: Bench.mark) }, log: { _ in })
    parts.launcher = launcher
    let keeper = NearKeeper(parts)
    await keeper.serves(getpid())
    await #expect(throws: HelperFailure.self) {
      try await keeper.start(1, word: Bench.word, port: 80, in: Bench.mark)
    }
    #expect(launcher.count == 0)
  }

  @Test func eachHearsTheWaysOutAndNothingElse() async throws {
    let b = try await Bench()
    try await b.start(1)
    var first = b.made[0].far.lines.makeAsyncIterator()
    // Before anybody has looked it is not known, and that is said as such.
    #expect(try value(await first.next()) == waysOut(nil))
    // It asks for a key as `xinu-house` does, and gets no answer: the next line is of the network again.
    b.made[0].far.send(Data(#"{"id":1,"op":"read","name":"house.fabric"}"#.utf8))
    let all = ["192.0.2.1", "fe80::1%en0"]
    await b.network(NetworkNow(mark: Bench.mark, waysOut: all))
    #expect(try value(await first.next()) == waysOut(all))
    try await b.start(2)
    var second = b.made[1].far.lines.makeAsyncIterator()
    #expect(try value(await second.next()) == waysOut(all))
    // The same again is no news.
    await b.network(NetworkNow(mark: Bench.mark, waysOut: all))
    await b.network(NetworkNow(mark: Bench.mark, waysOut: []))
    #expect(try value(await first.next()) == waysOut([]))
    #expect(try value(await second.next()) == waysOut([]))
    await b.keeper.stop()
  }

  @Test func eachLivesInTheNetworkForWhichItWasAsked() async throws {
    // SIGTERM must not close the stub's sockets while the last line is still queued.
    let b = try await Bench(obeys: [SIGKILL])
    #expect(await b.fault { try await b.start(1, in: Bench.other) } == .conflict)
    #expect(b.launcher.count == 0)
    let own = NetworkNow(mark: Bench.mark, waysOut: ["192.0.2.1"])
    await b.network(own)
    try await b.start(1)
    var lines = b.made[0].far.lines.makeAsyncIterator()
    #expect(try value(await lines.next()) == waysOut(["192.0.2.1"]))
    // Nobody can say for a moment which network it is: it reaches nobody and stays. That this is over, nobody tells.
    await b.network(NetworkNow(isUnsure: true, waysOut: ["192.0.2.1"]))
    #expect(try value(await lines.next()) == waysOut(nil))
    b.now.network.withLock { $0 = own }
    await until { b.clock.waits(NearKeeper.looks) }
    b.clock.advance(NearKeeper.looks)
    #expect(try value(await lines.next()) == waysOut(["192.0.2.1"]))
    #expect(b.made[0].signals.isEmpty)
    // Another one, with routers of its own, of which this program hears nothing.
    await b.network(NetworkNow(mark: Bench.other, waysOut: ["198.51.100.1"]))
    #expect(try value(await lines.next()) == waysOut(nil))
    await until { !b.made[0].signals.isEmpty }
    b.made[0].end(DaemonExit(code: nil))
    await until { b.roles.isEmpty }
    #expect(b.made[0].signals == [SIGTERM])
  }

  /// The network changes between the last look and the first word, and nobody has said so yet.
  @Test func theFirstWordIsOfTheNetworkThatWasAskedFor() async throws {
    // SIGTERM must not close the stub's sockets while the last line is still queued.
    let b = try await Bench(obeys: [SIGKILL])
    let other = NetworkNow(mark: Bench.other, waysOut: ["198.51.100.1"])
    b.launcher.whenMade.withLock { $0 = { b.now.network.withLock { $0 = other } } }
    try await b.start(1)
    var lines = b.made[0].far.lines.makeAsyncIterator()
    #expect(try value(await lines.next()) == waysOut(nil))
    await until { !b.made[0].signals.isEmpty }
    b.made[0].end(DaemonExit(code: nil))
    await until { b.roles.isEmpty }
    #expect(b.made[0].signals == [SIGTERM])
  }

  @Test func whatChangedWhileTheOneBeforeEndedCounts() async throws {
    let b = try await Bench(obeys: [SIGKILL])
    try await b.start(1)
    let next = Task { await b.fault { try await b.start(1) } }
    await until { b.clock.waits(NearKeeper.orderly) }
    try b.run.markStopped()
    b.clock.advance(NearKeeper.orderly)
    #expect(await next.value == .conflict && b.launcher.count == 1)
  }

  @Test func onlyTheDaemonOfThisAppHearsTheWord() async throws {
    let b = try await Bench()
    await b.keeper.serves(getppid())
    #expect(await b.fault { try await b.start(1) } == .toolFailed)
    #expect(b.launcher.count == 0)
    var lines = b.doors[0].next().lines.makeAsyncIterator()
    #expect(await lines.next() == nil, "nothing was said")
  }

  @Test func whatAnEarlierHostLeftEndsOnceAndNothingOfThisOne() async throws {
    let b = try await Bench()
    b.launcher.table.rows.withLock { $0[900] = .init(start: 1, group: 900, obeys: [SIGTERM]) }
    try b.run.add(
      ProcessRecord(pid: 900, startedAt: 1, role: "near", group: true, boot: "boot 1"))
    async let first: Void = b.start(1)
    async let second: Void = b.start(2)
    _ = try await (first, second)
    try await b.start(3)
    #expect(b.launcher.table.signals.withLock { $0.map(\.pid) } == [900])
    #expect(b.launcher.count == 3 && b.roles == ["near", "near", "near"])
    await b.keeper.stop()
  }

  @Test func oneThatFellIsNotStartedAgainByItself() async throws {
    let b = try await Bench()
    try await b.start(1)
    b.made[0].end(DaemonExit(code: 0))
    await until { b.roles.isEmpty }
    await until { b.clock.sleepers == 0 }
    #expect(b.launcher.count == 1)
    try await b.start(1)
    #expect(b.launcher.count == 2)
    await b.keeper.stop()
  }
}
