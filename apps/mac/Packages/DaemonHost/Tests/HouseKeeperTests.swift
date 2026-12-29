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
  static let mark = String(repeating: "m", count: 43)
  static let other = String(repeating: "o", count: 43)
  let clock = TestClock()
  let launcher: StubLauncher
  let memory = Memory()
  let scratch: Scratch
  let run: RunFolder
  let door: Door
  let keeper: HouseKeeper
  let isOurs = Allowed()
  let network = Network()
  let log = Log()
  let approvals = Approvals()
  final class Allowed: Sendable { let now = Mutex(true) }
  final class Network: Sendable { let now = Mutex(NetworkNow(mark: Bench.mark)) }
  final class Approvals: Sendable { let now = Mutex(HouseApprovals(HelperState())) }
  final class Log: Sendable { let said = Mutex<[String]>([]) }

  init(obeys: Set<Int32> = [SIGTERM, SIGKILL], hasProfile: Bool = true) async throws {
    launcher = StubLauncher(obeys: obeys)
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    door = try Door(run)
    let (data, isOurs, network, log) = (scratch.url, isOurs, network, log)
    let approvals = approvals
    var parts = HouseKeeper.Parts(
      plan: {
        hasProfile
          ? LaunchPlan(house: ["/bin/x", "house"], profile: "(version 1)", data: data) : nil
      }, isOurs: { isOurs.now.withLock { $0 } }, secrets: Secrets(vault: memory), run: run,
      table: launcher.table, clock: clock,
      network: { network.now.withLock { $0 } },
      approvals: { approvals.now.withLock { $0 } },
      log: { line in log.said.withLock { $0.append(String(decoding: line, as: UTF8.self)) } })
    parts.launcher = launcher
    keeper = HouseKeeper(parts)
    // The door lies in this process, so this process is the daemon.
    await keeper.serves(getpid())
  }

  func start(in mark: String = Self.mark) async throws {
    let asked: JSONObject = ["word": .string(Self.word), "mark": .string(mark)]
    _ = try await keeper.handle(.houseStart, .object(asked))
  }
  /// What a start answers that is refused.
  func refusal(in mark: String = Self.mark) async -> ErrorCode? {
    do { try await start(in: mark) } catch { return (error as? HelperFailure)?.code }
    return nil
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

@Suite("house.keeper", .timeLimit(.minutes(1))) struct HouseKeeperTests {
  @Test func theProgramGetsTheConnectionOnWhichTheWordWasSaid() async throws {
    let b = try await Bench()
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
    #expect(HostChild.allCases.filter(\.keepsResponsibility) == [.house, .helper, .near])
  }

  @Test func withoutAProfileOrWithAChangedFileNothingIsStarted() async throws {
    let none = try await Bench(hasProfile: false)
    let failure = await #expect(throws: HelperFailure.self) { try await none.start() }
    #expect(failure?.code == .unsupported && none.launcher.count == 0)
    let changed = try await Bench()
    changed.isOurs.now.withLock { $0 = false }
    await #expect(throws: HelperFailure.self) { try await changed.start() }
    #expect(changed.launcher.count == 0)
    // Nor after a Stop of the owner.
    let stopped = try await Bench()
    try stopped.run.markStopped()
    await #expect(throws: HelperFailure.self) { try await stopped.start() }
    #expect(stopped.launcher.count == 0)
  }

  @Test func afterAFallItWaitsForTheDaemonToAskAgain() async throws {
    let b = try await Bench()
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
    let b = try await Bench(obeys: [SIGKILL])
    try await b.start()
    let first = b.launcher.last
    let second = Task { try await b.start() }
    await until { b.clock.waits(HouseKeeper.orderly) }
    #expect(b.launcher.count == 1 && first.signals == [SIGTERM])
    b.clock.advance(HouseKeeper.orderly)
    try await second.value
    #expect(first.signals == [SIGTERM, SIGKILL] && b.launcher.count == 2)

    // One that nothing ends keeps its record, and the next start is refused.
    let c = try await Bench(obeys: [])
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
    let b = try await Bench()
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
    let b = try await Bench()
    try await b.start()
    var lines = b.launcher.last.far.lines.makeAsyncIterator()
    #expect(try await said("home", &lines) == .null)
    // The ways out are the same, and the home is another one all the same.
    b.network.now.withLock {
      $0.home = HomeFacts(
        interface: "en7", v4: nil, v6: "fe80::9%en7", prefixes: ["fd00:1::/64"],
        routes: [.init(prefix: "fd00:2::/64", router: "fe80::1%en7")],
        own: ["192.0.2.9", "fe80::9%en7"])
    }
    await b.keeper.leaves(by: nil)
    func known() -> JSONValue {
      let route: JSONObject = [
        "prefix": .string("fd00:2::/64"), "router": .string("fe80::1%en7"),
      ]
      return .object([
        "interface": .string("en7"), "v4": .null, "v6": .string("fe80::9%en7"),
        "prefixes": .array([.string("fd00:1::/64")]), "routes": .array([.object(route)]),
        "own": .array([.string("192.0.2.9"), .string("fe80::9%en7")]),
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
    b.network.now.withLock { $0.home = nil }
    await b.keeper.leaves(by: nil)
    #expect(try await said("home", &lines) == .null)
    await until { b.clock.waits(HouseKeeper.sayHome) }
    try await b.stop()
    await until { b.clock.sleepers == 0 }
  }

  @Test(
    "house.approvals: the program hears whose signature opens a door, and at once when a key goes")
  func itHearsWhoseSignatureCounts() async throws {
    let b = try await Bench()
    try await b.start()
    var lines = b.launcher.last.far.lines.makeAsyncIterator()
    // Before anybody has paired nobody can sign.
    let none = JSONValue.object(["epoch": .integer(0), "keys": .array([])])
    #expect(try await said("approvals", &lines) == none)
    var state = HelperState()
    state.epoch = 7
    state.devices["dev_1"] = .init(name: "Phone", kind: "phone", signPub: "s")
    state.keys["key_1"] = .init(deviceId: "dev_1", pub: "p", state: .active, way: .host)
    let paired = state
    b.approvals.now.withLock { $0 = HouseApprovals(paired) }
    await b.keeper.approvalsChanged()
    let key = JSONValue.object([
      "id": .string("key_1"), "device": .string("dev_1"), "pub": .string("p"),
    ])
    #expect(
      try await said("approvals", &lines)
        == .object(["epoch": .integer(7), "keys": .array([key])]))
    // One line that was lost is not for ever.
    await until { b.clock.waits(HouseKeeper.sayHome) }
    b.approvals.now.withLock { $0 = HouseApprovals(HelperState()) }
    b.clock.advance(HouseKeeper.sayHome)
    #expect(try await said("approvals", &lines) == none)
    try await b.stop()
    // Nobody hears it any more, and that is no fault.
    await b.keeper.approvalsChanged()
  }

  private static let place = HomeFacts(
    interface: "en7", v4: nil, v6: "fe80::9%en7", prefixes: ["fd00:1::/64"], routes: [])

  @Test("house.home: only in the network that was confirmed is anything started")
  func itStartsInTheConfirmedNetworkAlone() async throws {
    let b = try await Bench()
    #expect(await b.refusal(in: Bench.other) == .conflict)
    b.network.now.withLock { $0 = NetworkNow() }
    #expect(await b.refusal() == .conflict)
    b.network.now.withLock { $0 = NetworkNow(isUnsure: true) }
    #expect(await b.refusal() == .conflict)
    #expect(b.launcher.count == 0)
    // And no other word than a whole one: an older daemon names no home.
    let old = JSONValue.object(["word": .string(Bench.word)])
    let failure = await #expect(throws: HelperFailure.self) {
      try await b.keeper.handle(.houseStart, old)
    }
    #expect(failure?.code == .invalidArgument && b.launcher.count == 0)
  }

  @Test("house.home: in another network the program hears of no home at all, and ends")
  func itEndsWhenTheNetworkIsAnotherOne() async throws {
    let b = try await Bench(obeys: [SIGKILL])
    b.network.now.withLock { $0.home = Self.place }
    try await b.start()
    let program = b.launcher.last
    var lines = program.far.lines.makeAsyncIterator()
    #expect(try await said("home", &lines) != .null)
    // For a moment nobody can say which network it is: it reaches nothing, and stays.
    b.network.now.withLock { $0 = NetworkNow(isUnsure: true) }
    await b.keeper.leaves(by: nil)
    #expect(try await said("home", &lines) == .null)
    b.network.now.withLock { $0 = NetworkNow(mark: Bench.mark, home: Self.place) }
    await b.keeper.leaves(by: nil)
    #expect(try await said("home", &lines) != .null)
    #expect(program.signals.isEmpty)
    // Another one, with a home of its own. That is the first thing that the program hears.
    b.network.now.withLock { $0 = NetworkNow(mark: Bench.other, home: Self.place) }
    await b.keeper.leaves(by: ["192.0.2.1"])
    let first = try JSONDecoder().decode(JSONValue.self, from: try #require(await lines.next()))
    #expect(first.fields == ["home": .null])
    // The stub closes both ends on exit. Let it read the last line before it exits.
    await until { !program.signals.isEmpty }
    program.end(DaemonExit(code: nil))
    await until { b.roles.isEmpty }
    #expect(program.signals == [SIGTERM])
  }

  @Test("house.home: also a change of which nobody told is seen before the next word")
  func theMarkIsLookedAtBeforeEachWord() async throws {
    let b = try await Bench(obeys: [SIGKILL])
    b.network.now.withLock { $0.home = Self.place }
    try await b.start()
    var lines = b.launcher.last.far.lines.makeAsyncIterator()
    #expect(try await said("home", &lines) != .null)
    b.network.now.withLock { $0.mark = Bench.other }
    await until { b.clock.waits(HouseKeeper.sayHome) }
    b.clock.advance(HouseKeeper.sayHome)
    #expect(try await said("home", &lines) == .null)
    let program = b.launcher.last
    await until { !program.signals.isEmpty }
    program.end(DaemonExit(code: nil))
    await until { b.roles.isEmpty }
    #expect(program.signals == [SIGTERM])
  }

  @Test("house.start: what changed while the one before ended counts")
  func everythingIsLookedAtAgainAfterTheWait() async throws {
    for (why, change) in [
      ("a stop", { try $0.run.markStopped() }),
      ("another file", { $0.isOurs.now.withLock { $0 = false } }),
      ("another network", { $0.network.now.withLock { $0.mark = Bench.other } }),
    ] as [(String, (Bench) throws -> Void)] {
      let b = try await Bench(obeys: [SIGKILL])
      try await b.start()
      let second = Task { await b.refusal() }
      await until { b.clock.waits(HouseKeeper.orderly) }
      try change(b)
      b.clock.advance(HouseKeeper.orderly)
      #expect(await second.value != nil, "\(why)")
      #expect(b.launcher.count == 1, "\(why)")
    }
  }

  @Test("house.start: the word is said to the daemon that this app runs, and to no other program")
  func onlyTheDaemonOfThisAppHearsTheWord() async throws {
    let b = try await Bench()
    // The socket belongs to this process, and the daemon is another one.
    await b.keeper.serves(getppid())
    #expect(await b.refusal() == .toolFailed)
    #expect(b.launcher.count == 0)
    var lines = b.door.next().lines.makeAsyncIterator()
    #expect(await lines.next() == nil, "nothing was said")
    // Nor without a daemon.
    await b.keeper.stop()
    #expect(await b.refusal() == .conflict)
  }

  @Test("house.start: one that an earlier Xinu Host left behind ends first")
  func oneOfAnEarlierHostEndsFirst() async throws {
    let b = try await Bench()
    func leave(_ pid: Int32, obeys: Set<Int32>, role: String = "house") throws {
      b.launcher.table.rows.withLock { $0[pid] = .init(start: 1, group: pid, obeys: obeys) }
      try b.run.add(
        ProcessRecord(pid: pid, startedAt: 1, role: role, group: true, boot: "boot 1"))
    }
    try leave(900, obeys: [SIGTERM])
    try leave(901, obeys: [SIGTERM], role: "link")
    try await b.start()
    #expect(b.launcher.table.signals.withLock { $0.map(\.pid) } == [900])
    #expect(b.launcher.count == 1 && b.roles.sorted() == ["house", "link"])
    try await b.stop()
    // One that nothing ends: two would write to the same files.
    try leave(902, obeys: [])
    let refusal = await finish(b.clock) { await b.refusal() }
    #expect(refusal == .conflict && b.launcher.count == 1)
    let sent = b.launcher.table.signals.withLock { $0.filter { $0.pid == 902 }.map(\.signal) }
    #expect(sent == [SIGTERM, SIGKILL])
  }

  @Test func howManyNetworksWereLeftOutIsLoggedOnceAndNoneIsNamed() async throws {
    let b = try await Bench()
    b.network.now.withLock {
      $0.home = Self.place
      $0.home?.leftOut = 3
    }
    try await b.start()
    await b.keeper.leaves(by: nil)
    try await b.stop()
    let said = b.log.said.withLock { $0 }
    #expect(said == [#"{"event":"house.networks_left_out","count":3}"# + "\n"])
  }

  @Test func itReadsAndStoresTheKeysOfTheHouseAndNoOther() async throws {
    let b = try await Bench()
    b.memory.items.withLock { $0["provider.a"] = Data("theirs".utf8) }
    try await b.start()
    let program = b.launcher.last.far
    var answers = program.lines.makeAsyncIterator()
    // The ways out, the keys of the owner and the home.
    for _ in 0..<3 { _ = await answers.next() }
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
