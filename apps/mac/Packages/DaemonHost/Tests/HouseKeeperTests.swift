import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost
@testable import HelperCore

private final class Memory: SecretVault {
  let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] { [] }
}

/// The daemon while it waits for the program: it listens at `run/house.sock`.
final class Door: Sendable {
  private let listening: Int32
  private let path: String
  init(_ run: RunFolder, _ name: String = "house.sock") throws {
    try FileManager.default.createDirectory(at: run.folder, withIntermediateDirectories: true)
    path = run.folder.appending(path: name).path(percentEncoded: false)
    unlink(path)
    listening = socket(AF_UNIX, SOCK_STREAM, 0)
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
    let bound = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(listening, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    try #require(bound == 0 && listen(listening, 8) == 0)
  }
  deinit {
    close(listening)
    unlink(path)
  }
  /// The connection that comes next. One has come when this is asked, since a connection waits for nobody.
  func next() -> LineChannel { LineChannel(descriptor: accept(listening, nil, nil)) }
}

private struct Bench {
  static let word = String(repeating: "w", count: 43)
  let clock = TestClock()
  let launcher: StubLauncher
  let memory = Memory()
  let scratch: Scratch
  let run: RunFolder
  let door: Door
  let keeper: HouseKeeper
  let isOurs = Allowed()
  let home = Home()
  final class Allowed: Sendable { let now = Mutex(true) }
  final class Home: Sendable { let now = Mutex<HomeFacts?>(nil) }

  init(obeys: Set<Int32> = [SIGTERM, SIGKILL], hasProfile: Bool = true) throws {
    launcher = StubLauncher(obeys: obeys)
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    door = try Door(run)
    let (data, isOurs, home) = (scratch.url, isOurs, home)
    var parts = HouseKeeper.Parts(
      plan: {
        hasProfile
          ? LaunchPlan(house: ["/bin/x", "house"], profile: "(version 1)", data: data) : nil
      }, isOurs: { isOurs.now.withLock { $0 } }, secrets: Secrets(vault: memory), run: run,
      table: launcher.table, clock: clock,
      home: { home.now.withLock { $0 } }, log: { _ in })
    parts.launcher = launcher
    keeper = HouseKeeper(parts)
  }

  func start() async throws {
    _ = try await keeper.handle(.houseStart, .object(["word": .string(Self.word)]))
  }
  func stop() async throws { _ = try await keeper.handle(.houseStop, .object([:])) }
  var roles: [String] { run.records().all.map(\.role) }
}

/// The next line that says something of this name. What it says of anything else is passed over.
private func said<Lines: AsyncIteratorProtocol>(
  _ name: String, _ lines: inout Lines
) async throws -> JSONValue where Lines.Element == Data {
  while true {
    let line = try #require(await lines.next())
    let fields = try JSONDecoder().decode(JSONValue.self, from: line).fields
    if let value = fields[name] { return value }
  }
}

private func text(_ line: Data?) -> String? { line.map { String(decoding: $0, as: UTF8.self) } }

@Suite("house.keeper") struct HouseKeeperTests {
  @Test func theProgramGetsTheConnectionOnWhichTheWordWasSaid() async throws {
    let b = try Bench()
    try await b.start()
    #expect(b.launcher.count == 1 && b.roles == ["house"])
    let daemon = b.door.next()
    var lines = daemon.lines.makeAsyncIterator()
    #expect(text(await lines.next()) == Bench.word)
    // What the program says from now on goes to the daemon, and not through this app.
    let program = try #require(b.launcher.houses.withLock { $0.last?.daemon })
    program.send(Data("ready".utf8))
    #expect(text(await lines.next()) == "ready")
    daemon.send(Data("describe".utf8))
    var asked = program.lines.makeAsyncIterator()
    #expect(text(await asked.next()) == "describe")
    try await b.stop()
    #expect(b.launcher.last.signals == [SIGTERM])
    await until { b.roles.isEmpty }
  }

  @Test func onlyInsideItsProfileIsItStartedWithThePermissionsOfThisApp() throws {
    let data = URL(filePath: "/tmp/x", directoryHint: .isDirectory)
    let house = LaunchPlan(house: ["/bin/x", "y"], profile: "(version 1)", data: data)
    #expect(house.program == "/usr/bin/sandbox-exec" && house.keepsResponsibility)
    #expect(house.arguments == ["-p", "(version 1)", "/bin/x", "y"])
    #expect(!LaunchPlan(program: "/bin/x", arguments: [], data: data).keepsResponsibility)
    #expect(HostChild.allCases.filter(\.keepsResponsibility) == [.house, .near])
  }

  @Test func withoutAProfileOrWithAChangedFileNothingIsStarted() async throws {
    let none = try Bench(hasProfile: false)
    let failure = await #expect(throws: HelperFailure.self) { try await none.start() }
    #expect(failure?.code == .unsupported && none.launcher.count == 0)
    let changed = try Bench()
    changed.isOurs.now.withLock { $0 = false }
    await #expect(throws: HelperFailure.self) { try await changed.start() }
    #expect(changed.launcher.count == 0)
    // Nor after a Stop of the owner.
    let stopped = try Bench()
    try stopped.run.markStopped()
    await #expect(throws: HelperFailure.self) { try await stopped.start() }
    #expect(stopped.launcher.count == 0)
  }

  @Test func afterAFallItWaitsForTheDaemonToAskAgain() async throws {
    let b = try Bench()
    try await b.start()
    b.launcher.last.end(DaemonExit(code: nil))
    await until { b.roles.isEmpty }
    #expect(b.launcher.count == 1 && b.clock.sleepers == 0)
    try await b.start()
    #expect(b.launcher.count == 2 && b.roles == ["house"])
    try await b.stop()
  }

  @Test func thereIsNeverASecondOneBesideTheFirst() async throws {
    // It hears a KILL alone.
    let b = try Bench(obeys: [SIGKILL])
    try await b.start()
    let first = b.launcher.last
    let second = Task { try await b.start() }
    await until { b.clock.waits(HouseKeeper.orderly) }
    #expect(b.launcher.count == 1 && first.signals == [SIGTERM])
    b.clock.advance(HouseKeeper.orderly)
    try await second.value
    #expect(first.signals == [SIGTERM, SIGKILL] && b.launcher.count == 2)

    // One that nothing ends keeps its record, and the next start is refused.
    let c = try Bench(obeys: [])
    try await c.start()
    let refused = Task { try await c.start() }
    await until { c.clock.waits(HouseKeeper.orderly) }
    c.clock.advance(HouseKeeper.orderly)
    await until { c.clock.waits(HouseKeeper.afterKill) }
    c.clock.advance(HouseKeeper.afterKill)
    await #expect(throws: HelperFailure.self) { try await refused.value }
    #expect(c.launcher.count == 1 && c.roles == ["house"])
    c.launcher.last.end(DaemonExit(code: nil))
    b.launcher.last.end(DaemonExit(code: nil))
  }

  @Test func theProgramAloneHearsHowOneLeavesThisNetwork() async throws {
    let b = try Bench()
    // Before anybody has looked it is not known, and that is said as such.
    try await b.start()
    var first = b.launcher.last.far.lines.makeAsyncIterator()
    #expect(try await said("waysOut", &first) == .null)
    let all = ["192.0.2.1", "fe80::1%en0"]
    await b.keeper.leaves(by: all)
    // The same again is no news.
    await b.keeper.leaves(by: all)
    await b.keeper.leaves(by: [])
    let known = JSONValue.array(all.map { .string($0) })
    #expect(try await said("waysOut", &first) == known)
    #expect(try await said("waysOut", &first) == .array([]))
    await b.keeper.leaves(by: all)
    try await b.stop()
    // The next one knows it from its first line on.
    try await b.start()
    var next = b.launcher.last.far.lines.makeAsyncIterator()
    #expect(try await said("waysOut", &next) == known)
    try await b.stop()
  }

  @Test(
    "house.home: the program hears what it may reach at its start, at each change and every 30 seconds"
  )
  func itHearsOfTheHomeForAsLongAsItRuns() async throws {
    let b = try Bench()
    try await b.start()
    var lines = b.launcher.last.far.lines.makeAsyncIterator()
    #expect(try await said("home", &lines) == .null)
    // The ways out are the same, and the home is another one all the same.
    b.home.now.withLock {
      $0 = HomeFacts(
        interface: "en7", v4: nil, v6: "fe80::9%en7", prefixes: ["fd00:1::/64"],
        routes: [.init(prefix: "fd00:2::/64", router: "fe80::1%en7")])
    }
    await b.keeper.leaves(by: nil)
    func known() -> JSONValue {
      let route: JSONObject = [
        "prefix": .string("fd00:2::/64"), "router": .string("fe80::1%en7"),
      ]
      return .object([
        "interface": .string("en7"), "v4": .null, "v6": .string("fe80::9%en7"),
        "prefixes": .array([.string("fd00:1::/64")]), "routes": .array([.object(route)]),
        "until": .integer(Int64(b.clock.now().millis) + 45_000),
      ])
    }
    #expect(try await said("home", &lines) == known())
    // Each word holds until after the next one.
    #expect(HouseKeeper.sayHome < HouseKeeper.homeHolds)
    for _ in 0..<2 {
      await until { b.clock.waits(HouseKeeper.sayHome) }
      b.clock.advance(HouseKeeper.sayHome)
      #expect(try await said("home", &lines) == known())
    }
    b.home.now.withLock { $0 = nil }
    await b.keeper.leaves(by: nil)
    #expect(try await said("home", &lines) == .null)
    await until { b.clock.waits(HouseKeeper.sayHome) }
    try await b.stop()
    await until { b.clock.sleepers == 0 }
  }

  @Test func itReadsAndStoresTheKeysOfTheHouseAndNoOther() async throws {
    let b = try Bench()
    b.memory.items.withLock { $0["provider.a"] = Data("theirs".utf8) }
    try await b.start()
    let program = b.launcher.last.far
    var answers = program.lines.makeAsyncIterator()
    // The ways out and the home.
    for _ in 0..<2 { _ = await answers.next() }
    func ask(_ line: String) async throws -> JSONObject {
      program.send(Data(line.utf8))
      let answer = try #require(await answers.next())
      return try JSONDecoder().decode(JSONValue.self, from: answer).fields
    }
    #expect(
      try await ask(#"{"id":1,"op":"read","name":"house.fabric"}"#)
        == ["id": .integer(1), "value": .null])
    #expect(
      try await ask(#"{"id":2,"op":"store","name":"house.fabric","value":"a2V5"}"#)["failed"] == nil
    )
    #expect(b.memory.items.withLock { $0["house.fabric"] } == Data("key".utf8))
    #expect(
      try await ask(#"{"id":3,"op":"read","name":"house.fabric"}"#)["value"] == .string("a2V5"))
    // An empty one is none.
    _ = try await ask(#"{"id":4,"op":"store","name":"house.fabric","value":""}"#)
    #expect(b.memory.items.withLock { $0["house.fabric"] } == nil)
    for name in ["provider.a", "link.host", "daemon.identity", "network.mark", "house.x"] {
      for op in [#""read""#, #""store","value":"eA==""#] {
        let answer = try await ask(#"{"id":5,"op":\#(op),"name":"\#(name)"}"#)
        #expect(answer["failed"] == .bool(true) && answer["value"] == nil, "\(name)")
      }
    }
    #expect(b.memory.items.withLock { $0 } == ["provider.a": Data("theirs".utf8)])
    try await b.stop()
  }

  /// With a real process: the two channels lie where `xinu-house` looks for them, and nothing else is open.
  @Test func theConnectionIsDescriptorThreeAndTheKeysAreDescriptorFour() async throws {
    let scratch = try Scratch()
    var ends: [Int32] = [0, 0]
    try #require(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    let daemon = LineChannel(descriptor: ends[0])
    let script = """
      read a <&3; echo "3 $a" >&3; read b <&4; echo "4 $b" >&4
      for n in 5 6 7 8 9 10 11 12 13 14; do [ -e /dev/fd/$n ] && echo "open $n" >&3; done; exit 0
      """
    let plan = LaunchPlan(
      house: ["/bin/sh", "-c", script], profile: "(version 1)(allow default)", data: scratch.url)
    let process = try HouseLauncher(log: { _ in }).launch(plan, daemon: ends[1])
    close(ends[1])
    daemon.send(Data("from the daemon".utf8))
    process.channel.send(Data("from the app".utf8))
    var said: [String] = []
    for await line in process.channel.lines { said.append(String(decoding: line, as: UTF8.self)) }
    for await line in daemon.lines { said.append(String(decoding: line, as: UTF8.self)) }
    #expect(said == ["4 from the app", "3 from the daemon"])
    #expect(await process.ended() == DaemonExit(code: 0))
  }
}
