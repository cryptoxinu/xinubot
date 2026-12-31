import Foundation
import HelperCore
import HelperTestSupport
import Installations
import LinkCore
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import DaemonHost

final class HostMemory: SecretVault, StateStorage {
  private let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] { [] }
  func load() throws -> Data? { try read("state") }
  func save(_ data: Data) throws { try write("state", data) }
}

struct Quiet: MacFacts, SleepBlocking, Notifying, Permissions, CommandRunner, OwnerPrompts {
  var yes = true
  var dataVolume: DataVolume.State?
  func session() -> SessionState {
    SessionState(loggedIn: true, onConsole: true, locked: false, displayOn: true, lidClosed: nil)
  }
  func bootTime() -> Int { 1 }
  func macosBuild() -> String { "test" }
  func loadPerCore() -> Double { 0 }
  func freeDiskBytes() -> Int { 1 }
  func freeOutsideBytes() -> Int? { nil }
  func diskBytes() -> Int? { nil }
  func volume() -> DataVolume.State? { dataVolume }
  func memory() -> XinuProtocol.HostMemory? { nil }
  func block(_ name: String, seconds: Int) -> UInt32? { 1 }
  func release(_ id: UInt32) {}
  func show(title: String, text: String) async -> Bool { true }
  func status(_ namespace: String) -> Permission { .notAsked }
  func ask(_ namespace: String) async -> Bool { false }
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? { nil }
  func confirm(_ question: OwnerQuestion) async throws -> Bool { yes }
}

/// A daemon in shell: it greets, then gives each later line the next answer.
private func daemon(_ answers: [String]) throws -> Launcher {
  let all = answers.map { "read line <&3; echo '\($0)' >&3" }.joined(separator: "\n")
  return try shell(
    """
    echo '{"jsonrpc":"2.0","id":1,"method":"system.health","params":{"schemaVersion":1}}' >&3
    read line <&3
    \(all)
    while read line <&3; do :; done
    """)
}

/// A daemon in shell that serves: each question for its status gets the next answer, and the last one again and again.
func serving(_ all: [String]) throws -> Launcher {
  let steps = all.enumerated().map { "\($0.offset)) result='\($0.element)';;" }.joined(
    separator: "\n")
  return try shell(
    """
    echo '{"jsonrpc":"2.0","id":1,"method":"system.health","params":{"schemaVersion":1}}' >&3
    n=0
    while read line <&3; do
      case "$line" in *'"method"'*) ;; *) continue;; esac
      id=${line#*\\"id\\":}; id=${id%%[,\\}]*}
      case "$line" in *daemon.shutdown*) exit 0;; *daemon.status*)
        case "$n" in
        \(steps)
        esac
        n=$((n + 1));;
      esac
      echo "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":$id,\\"result\\":$result}" >&3
    done
    """)
}

private func answer(_ id: Int, _ result: String) -> String {
  "{\"jsonrpc\":\"2.0\",\"id\":\(id),\"result\":\(result)}"
}

/// A network with one router, which is another one when a test says so.
private final class OneRouter: NetworkReading {
  private let ways = Mutex(["192.0.2.1"])
  private let (stream, says) = AsyncStream<Void>.makeStream()
  var waysOut: [String] { ways.withLock { $0 } }
  /// Another router, of which the system tells.
  func turns(to all: [String]) {
    ways.withLock { $0 = all }
    says.yield()
  }
  func facts() -> NetworkFacts? {
    NetworkFacts(
      proof: .hardware("02:00:00:00:00:01"), subnet: nil, prefixes: [], link: .wifi, since: .now,
      waysOut: waysOut)
  }
  func changes() -> AsyncStream<Void> { stream }
}

/// A daemon in shell that leaves the first call of `method` without an answer, and gives every other call the result of
/// its method. What it was asked stands in the log.
private func daemon(missing method: String, _ results: [String: String], _ log: Lines) throws
  -> Launcher
{
  let cases = results.map { "*\($0.key)*) result='\($0.value)';;" }.joined(separator: "\n")
  return try shell(
    """
    echo '{"jsonrpc":"2.0","id":1,"method":"system.health","params":{"schemaVersion":1}}' >&3
    missed=
    while read line <&3; do
      case "$line" in *'"method"'*) ;; *) continue;; esac
      echo "$line" >&2
      case "$line" in *\(method)*) if [ -z "$missed" ]; then missed=1; continue; fi;; esac
      id=${line#*\\"id\\":}; id=${id%%[,\\}]*}
      case "$line" in
      \(cases)
      esac
      echo "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":$id,\\"result\\":$result}" >&3
    done
    """, log: log)
}

/// The program of the link says that it has its library.
private struct WithLibrary: CommandRunner {
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    CommandResult(status: LinkExit.done, output: "")
  }
}

struct HostBench {
  let core: HostCore
  let launcher: any DaemonLaunching
  let clock = TestClock()
  let launchd = StubLaunchd()
  let scratch: Scratch
  let run: RunFolder
  let memory = HostMemory()
  let state: StateBox
  let keeper: LinkKeeper?

  init(
    _ launcher: any DaemonLaunching, says yes: Bool = true,
    table: any ProcessTable = SystemProcesses(),
    restore: HostCore.Parts.Restoring = .init(), link: StubLauncher? = nil,
    volume: DataVolume.State? = nil,
    house: ((RunFolder, URL, TestClock) -> HouseKeeper)? = nil,
    near: ((RunFolder, URL, TestClock) -> NearKeeper)? = nil, network: NetworkWatch? = nil,
    machine: MachineKeeper? = nil,
    installation: ((Scratch) -> ThisInstallation) = { _ in ThisInstallation() }
  ) throws {
    self.launcher = launcher
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    let quiet = Quiet(yes: yes, dataVolume: volume)
    state = try StateBox(storage: memory)
    let posture = Posture(
      commands: quiet, home: scratch.url.path, privateFolders: [], programs: [], browsers: [],
      administrators: { nil })
    let monitor = HealthMonitor(
      state: state, posture: posture, commands: quiet, permissions: quiet, mac: quiet, clock: clock,
      version: "1", profile: { nil })
    let service = HelperService(
      .init(
        state: state, secrets: Secrets(vault: memory), mac: quiet, sleep: quiet, notices: quiet,
        prompts: quiet, permissions: quiet, clock: clock, appVersion: "1",
        posture: { monitor.postureRows() }, dates: { monitor.dateRows() }, wantsEnclave: true,
        installation: installation(scratch)))
    keeper = link.map { [memory, run, clock, scratch, state] link in
      var parts = LinkKeeper.Parts(
        program: "/bin/x", data: scratch.url, isOurs: { true }, state: state,
        secrets: Secrets(vault: memory), commands: WithLibrary(), run: run, table: link.table,
        clock: clock)
      parts.launcher = link
      return LinkKeeper(parts)
    }
    core = HostCore(
      .init(
        service: service, monitor: monitor, state: state, clock: clock, run: run,
        table: table, launchd: launchd, launcher: launcher, isOurs: { true },
        notices: quiet, labels: ["our.job"], restore: restore, link: keeper,
        house: house?(run, scratch.url, clock), near: near?(run, scratch.url, clock),
        network: network, machine: machine))
  }

  func running() async {
    for await now in await core.supervisor.conditions() where now == .greeted { return }
  }
  func kill() {
    for one in run.records().all where one.role == "daemon" { Darwin.kill(-one.pid, SIGKILL) }
  }
}

extension Result where Failure == any Error {
  fileprivate init(_ work: () async throws -> Success) async {
    do { self = .success(try await work()) } catch { self = .failure(error) }
  }
}

private func status(serving: Bool = true, paused: Bool = false) -> String {
  #"{"serving":\#(serving),"port":1,"paused":\#(paused),"epoch":4,"counts":{"approval":2},"components":[{"component":"module.x","state":"degraded","detail":"It fell."}]}"#
}

@Suite("host-core") struct HostCoreTests {
  /// R-247: what the operator of a shared computer sees, written by Xinu Host, and the daemon hears of each change there.
  @Test("status.follows: the state goes into the file, and a new level to the daemon, each once")
  func theOperatorsListFollowsTheState() async throws {
    let paths = { (scratch: Scratch) in
      HostPaths(
        root: "\(scratch.url.path)/host", volumes: "\(scratch.url.path)/home",
        jobs: "\(scratch.url.path)/jobs", homes: "\(scratch.url.path)/users")
    }
    let b = try HostBench(
      daemon([answer(1, #"{"ok":true}"#)]),
      installation: { scratch in
        ThisInstallation(
          HostedRecord(
            generation: 1, accountUUID: UUID().uuidString, uid: 21_001, account: "xinuhosted1",
            volumeUUID: UUID().uuidString, dataRoot: "/x", releaseDir: "/y", operatorName: "Kim",
            limits: .init(diskGB: 30, peakMB: 3500, runs: 2), nightlyHour: 4),
          paths: paths(scratch))
      })
    let seen = {
      SeenStatus(path: paths(b.scratch).status(1), now: b.clock.millis())
    }
    await b.core.followHost(.starting)
    #expect(seen()?.state == .starting && seen()?.daemonKeyHash != nil)
    #expect(b.core.service.installation.hasNews(b.clock.millis()))
    await b.core.begin()
    await b.running()
    await b.core.followHost(.serving)
    #expect(seen()?.state == .running)
    #expect(!b.core.service.installation.hasNews(b.clock.millis()))
    await b.core.followHost(.down("a sentence of this Mac"))
    #expect(seen()?.state == .fault("daemon"))
    b.kill()
  }

  @Test func theStartedDaemonIsGreetedAndAsked() async throws {
    let b = try HostBench(daemon([answer(1, status(paused: true))]))
    await b.core.begin()
    await b.running()
    let records = b.run.records().all
    #expect(Set(records.map(\.role)) == ["host", "daemon"])
    #expect(records.allSatisfy { $0.startedMicros != nil && $0.boot != nil })
    let view = await b.core.look()
    #expect(view.state == .serving && view.status?.paused == true)
    #expect(view.rows.contains { $0.component == "daemon" && $0.state == "ok" })
    #expect(view.rows.contains { $0.component == "module.x" && $0.sentence == "It fell." })
    b.kill()
  }

  /// It may have ended because its volume went away, and what it wrote then would lie on the start disk.
  @Test(.timeLimit(.minutes(1)), arguments: [DataVolume.State.locked, .missing, .wrong])
  func noDaemonStartsWithoutItsVolume(volume: DataVolume.State) async throws {
    let launcher = StubLauncher()
    let b = try HostBench(launcher, volume: volume)
    await b.core.begin()
    for await now in await b.core.supervisor.conditions() where now != .starting && now != .stopped
    {
      #expect(now == .waitsForOwner(volume.sentence))
      break
    }
    #expect(launcher.count == 0)
    let row = await b.core.look().rows.first { $0.component == "volume" }
    #expect(row?.state == volume.rawValue && row?.weight == .critical)
  }

  /// Root's folder for this account is there, and the place of its volume is gone. A bot that began in the home folder
  /// then would have forgotten everything.
  @Test func whereThePlaceOfTheVolumeIsGoneNothingBeginsAnew() async throws {
    let scratch = try Scratch()
    let own = scratch.url.appending(path: NSUserName(), directoryHint: .isDirectory)
    try scratch.write(
      "\(NSUserName())/installed.txt", "volume-id\t\(UUID().uuidString)\ncheck\t0\n")
    let volume = DataVolume(base: scratch.url)
    let home = DataRoot.folder(nil).path(percentEncoded: false)
    let wasThere = FileManager.default.fileExists(atPath: home)

    let plan = LaunchPlan(
      program: "/bin/sh", arguments: ["-c", "exit 1"], data: DataRoot.folder(volume))
    let b = try HostBench(Launcher(plan: { _ in plan }, log: { _ in }), volume: volume?.state())
    await b.core.begin()
    for await now in await b.core.supervisor.conditions() where now != .starting && now != .stopped
    {
      #expect(now == .waitsForOwner(DataVolume.State.missing.sentence))
      break
    }
    #expect(!b.run.records().all.contains { $0.role == "daemon" })
    #expect(try FileManager.default.contentsOfDirectory(atPath: own.path) == ["installed.txt"])
    #expect(FileManager.default.fileExists(atPath: home) == wasThere)
    await b.core.end()
  }

  @Test func aGreetingAloneIsNotWorking() async throws {
    let b = try HostBench(daemon([answer(1, status(serving: false)), "nothing"]))
    await b.core.begin()
    #expect(await b.core.look().state == .starting)
    await b.running()
    // It answers, and serves nothing yet.
    let first = await b.core.look()
    #expect(first.state == .starting && first.status?.serving == false)
    #expect(!first.rows.contains { $0.component == "daemon" && $0.weight == .fine })
    b.kill()
  }

  @Test func aGreetingWithoutAnAnswerIsStartingAndThenSilent() async throws {
    let b = try HostBench(daemon([]))
    let (core, clock) = (b.core, b.clock)
    await core.begin()
    await b.running()
    async let early = core.look()
    await until { clock.waits(5) }
    clock.advance(5)
    #expect(await early.state == .starting)
    clock.advance(HostCore.startPatience)
    async let late = core.look()
    await until { clock.waits(5) }
    clock.advance(5)
    #expect(await late.state == .silent)
    b.kill()
  }

  /// R-352: the restored host has a new key, and no code for a phone names the one before.
  @Test func aRestoreEndsTheLinkThatRunsWithTheOldKey() async throws {
    let link = StubLauncher()
    let b = try HostBench(daemon([]), link: link)
    let (core, memory, clock) = (b.core, b.memory, b.clock)
    let keeper = try #require(b.keeper)
    await core.begin()
    await b.running()
    let list = LinkAdmitParams(devices: [])
    func start(_ count: Int) async throws -> String {
      await keeper.admit(list)
      await until { link.count == count }
      for await line in link.last.far.lines {
        return try #require(JSONDecoder().decode(LinkOrder.self, from: line).start?.key)
      }
      return ""
    }
    func kept() throws -> String { base64url(try #require(try memory.read("link.host"))) }
    let old = try await start(1)
    let first = try kept()
    #expect(old == first)
    let did = await finish(clock) {
      try? await core.whileStopped { try memory.delete("link.host") }
    }
    #expect(did == true && b.run.records().all.map(\.role) == ["host"])
    #expect(link.count == 1 && keeper.health == .waiting)
    #expect(throws: HelperFailure.self) { try keeper.place() }
    let new = try await start(2)
    let now = try kept()
    #expect(new != old && new == now)
    // The key may be gone also when the rest of the work failed.
    await finish(clock) {
      _ = try? await core.whileStopped { throw HelperFailure(.toolFailed, "the disk is full") }
    }
    #expect(keeper.health == .waiting && b.run.records().all.map(\.role) == ["host"])
  }

  @Test(
    "stop.ends_machine: the bot's Mac is there only while a daemon speaks, and goes with it",
    arguments: ["the daemon dies", "the app ends"])
  func theMachineGoesWithTheDaemon(_ how: String) async throws {
    let (scratch, program) = (try Scratch(), StubLauncher())
    _ = try makeGuest("personal", in: scratch.url)
    let run = RunFolder(data: scratch.url)
    var parts = MachineKeeper.Parts(
      program: "/bin/x", data: scratch.url, isOurs: { true }, run: run, table: program.table,
      clock: TestClock(), kit: { _ in nil }, keepLogin: { _, _ in }, log: { _ in })
    parts.hostOS = OperatingSystemVersion(majorVersion: 27, minorVersion: 1, patchVersion: 0)
    parts.launcher = { _ in program }
    parts.soften = { _, _ in true }
    let keeper = MachineKeeper(parts)
    let b = try HostBench(daemon([]), machine: keeper)
    let core = b.core
    let start = try jsonValue(
      VmStartParams(
        space: "personal", attempt: 1, size: .init(memoryMb: 4096, cpus: 2, diskBytes: 1),
        proxy: .init(username: "a", password: "b")))
    await #expect(throws: HelperFailure.self) { try await keeper.handle(.vmStart, start) }
    await core.begin()
    await b.running()
    _ = try await keeper.handle(.vmStart, start)
    #expect(run.records().all.map(\.role) == ["machine"])
    // As the real one does: without its channel it shuts the guest down and leaves.
    let leaving = Task {
      for await _ in program.last.far.lines {}
      program.last.end(DaemonExit(code: 0))
    }
    if how == "the app ends" {
      await finish(b.clock) { await core.end() }
      await leaving.value
    } else {
      // Nobody asks the guest to end here. Red soon, and not after a minute.
      b.kill()
      for _ in 0..<500 where !run.records().all.isEmpty {
        try await Task.sleep(for: .milliseconds(10))
      }
    }
    #expect(run.records().all.isEmpty && program.last.signals.isEmpty)
  }

  /// A restore takes its time, so a daemon without an answer is not called hung meanwhile.
  @Test func aRestoreIsNoSilence() async throws {
    let isUnderWay = Mutex(true)
    let b = try HostBench(
      daemon([]), restore: .init(isUnderWay: { isUnderWay.withLock { $0 } }, staysDown: { nil }))
    let (core, clock) = (b.core, b.clock)
    await core.begin()
    await b.running()
    clock.advance(HostCore.startPatience)
    async let during = core.look()
    await until { clock.waits(5) }
    clock.advance(5)
    let view = await during
    #expect(view.state == .restoring)
    #expect(view.rows.contains { $0.component == "daemon" && $0.weight == .notice })
    isUnderWay.withLock { $0 = false }
    async let after = core.look()
    await until { clock.waits(5) }
    clock.advance(5)
    #expect(await after.state == .silent)
    b.kill()
  }

  /// `restore.is_no_bad_build`: an update that watches its new version (L86) never sees a stopped restore as a version that
  /// fell, and puts no other version in place while a restore is under way.
  @Test func aStoppedRestoreIsNoBadBuild() async throws {
    let why = Mutex<String?>("The disk is not connected.")
    let isUnderWay = Mutex(true)
    let b = try HostBench(
      shell("exit 1"),
      restore: .init(
        isUnderWay: { isUnderWay.withLock { $0 } }, staysDown: { why.withLock { $0 } }))
    let core = b.core
    await core.begin()
    for await now in await core.supervisor.conditions() {
      if case .down = now { Issue.record("it counts as a version that fell") }
      if case .waitsForOwner = now { break }
    }
    let view = await core.look()
    #expect(view.state == .waitsForOwner("The disk is not connected."))
    #expect(view.rows.contains { $0.component == "daemon" && $0.state == "restore_waits" })
    #expect(await core.standsStill() == "The disk is not connected.")
    #expect(!core.mayChangeBuild)
    // The same end without a restore is a fall, and is tried again.
    why.withLock { $0 = nil }
    isUnderWay.withLock { $0 = false }
    #expect(core.mayChangeBuild)
    await core.supervisor.start()
    for await now in await core.supervisor.conditions() where now == .retrying { break }
    #expect(await core.standsStill() == nil)
    await core.end()
  }

  @Test func aMissedAnswerAfterAGoodOneIsSilentAndKeepsNothingOld() async throws {
    let b = try HostBench(daemon([answer(1, status()), "nothing"]))
    let (core, clock) = (b.core, b.clock)
    await core.begin()
    await b.running()
    #expect(await core.look().state == .serving)
    async let second = core.look()
    await until { clock.waits(5) }
    clock.advance(5)
    let view = await second
    #expect(view.state == .silent && view.status == nil)
    #expect(view.rows.contains { $0.component == "daemon" && $0.weight == .critical })
    #expect(!view.rows.contains { $0.component == "module.x" })
    // After its end the last answer does not count either.
    b.kill()
    for await now in await core.supervisor.conditions() where now == .retrying { break }
    #expect(await core.look().state == .retrying)
    await core.end()
  }

  @Test func aPauseIsSaidOnlyOnTheDaemonsWord() async throws {
    let b = try HostBench(daemon([answer(1, #"{"ok":true}"#), "nothing"]))
    let (core, clock) = (b.core, b.clock)
    #expect(await core.pause() == .noAnswer)
    await core.begin()
    await b.running()
    #expect(await core.pause() == .paused)
    async let second = core.pause()
    await until { clock.waits(2) }
    clock.advance(2)
    #expect(await second == .noAnswer)
    b.kill()
  }

  @Test func aPauseBeforeAPlannedStopSaysWhenTheMacIsBack() async throws {
    let log = Lines()
    let b = try HostBench(daemon(missing: "nothing", ["daemon.pause": #"{"ok":true}"#], log))
    await b.core.begin()
    await b.running()
    #expect(await b.core.pause() == .paused)
    // What the daemon says to its log arrives apart from its answer.
    await until { log.text.contains("daemon.pause") }
    #expect(!log.text.contains("expectedBackAt"))
    #expect(await b.core.pause(expectedBackAt: Date(timeIntervalSince1970: 1000)) == .paused)
    await until { log.text.contains(#""expectedBackAt":1000000"#) }
    b.kill()
  }

  @Test(
    "house.keeper: with the daemon the house ends too, and the next daemon hears of the network",
    .timeLimit(.minutes(1)))
  func theHouseLivesWithItsDaemon() async throws {
    let (houses, log) = (StubLauncher(), Lines())
    let mark = String(repeating: "m", count: 43)
    let keeper = Mutex<HouseKeeper?>(nil)
    let network = NetworkWatch(NoNetwork(), key: { Data() }, clock: TestClock())
    let results = ["daemon.network_moved": #"{"ok":true}"#]
    let b = try HostBench(
      daemon(missing: "nothing", results, log),
      house: { run, data, clock in
        var parts = HouseKeeper.Parts(
          plan: { LaunchPlan(house: ["/bin/x"], profile: "(version 1)", data: data) },
          isOurs: { true }, secrets: Secrets(vault: HostMemory()), run: run, table: houses.table,
          clock: clock, network: { NetworkNow(mark: mark) },
          approvals: { HouseApprovals(HelperState()) }, log: { _ in })
        parts.launcher = houses
        let made = HouseKeeper(parts)
        keeper.withLock { $0 = made }
        return made
      }, network: network)
    await b.core.begin()
    await b.running()
    await until { log.text.contains("daemon.network_moved") }
    // The network was looked at and the daemon told, and still nothing runs that macOS would ask the owner about.
    #expect(houses.count == 0)
    let door = try Door(b.run)
    let word = JSONValue.object([
      "word": .string(String(repeating: "w", count: 43)), "mark": .string(mark),
    ])
    let house = try #require(keeper.withLock { $0 })
    // The daemon is a program of its own here, and the socket belongs to this test.
    await #expect(throws: HelperFailure.self) { try await house.handle(.houseStart, word) }
    #expect(houses.count == 0)
    await house.serves(getpid())
    _ = try await house.handle(.houseStart, word)
    #expect(houses.count == 1 && houses.last.signals.isEmpty)
    b.kill()
    await until { houses.last.signals == [SIGTERM] }
    // The next start of the daemon waits a second.
    await until { b.clock.waits(1) }
    b.clock.advance(1)
    await until { log.text.components(separatedBy: "daemon.network_moved").count == 3 }
    #expect(houses.count == 1, "only a daemon that needs it asks for it")
    b.kill()
    withExtendedLifetime(door) {}
  }

  @Test("near.host: they end with the daemon, and Stop finds each of them", .timeLimit(.minutes(1)))
  func theProgramsForOneDeviceLiveWithTheirDaemon() async throws {
    let (programs, router) = (StubLauncher(), OneRouter())
    let mark = String(repeating: "m", count: 43)
    let keeper = Mutex<NearKeeper?>(nil)
    let b = try HostBench(
      daemon(missing: "nothing", [:], Lines()),
      near: { run, data, clock in
        var parts = NearKeeper.Parts(
          plan: { _ in LaunchPlan(near: ["/bin/x"], profile: "(version 1)", data: data) },
          isOurs: { true }, run: run, table: programs.table, clock: clock,
          network: { NetworkNow(mark: mark, waysOut: router.waysOut) }, log: { _ in })
        parts.launcher = programs
        let made = NearKeeper(parts)
        keeper.withLock { $0 = made }
        return made
      }, network: NetworkWatch(router, key: { Data() }, clock: TestClock()))
    await b.core.begin()
    await b.running()
    #expect(programs.count == 0)
    let near = try #require(keeper.withLock { $0 })
    let doors = try [1, 4].map { try Door(b.run, "near\($0).sock") }
    let word = String(repeating: "w", count: 43)
    // The daemon is a program of its own here, and the sockets belong to this test.
    await #expect(throws: HelperFailure.self) {
      try await near.start(1, word: word, port: 80, in: mark)
    }
    #expect(programs.count == 0)
    await near.serves(getpid())
    try await near.start(1, word: word, port: 80, in: mark)
    try await near.start(4, word: word, port: 8080, in: mark)
    let all = programs.made.withLock { $0 }
    let heard = all.map { _ in Lines() }
    for (one, lines) in zip(all, heard) {
      Task { for await line in one.far.lines { lines.add(line + Data("\n".utf8)) } }
    }
    let first = #"{"waysOut":["192.0.2.1"]}"# + "\n"
    await until { heard.allSatisfy { $0.text == first } }
    // Nobody looks again here but for what the system tells. A word that does not come is red soon, and not after a minute.
    router.turns(to: ["192.0.2.2"])
    let both = first + #"{"waysOut":["192.0.2.2"]}"# + "\n"
    for _ in 0..<500 where !heard.allSatisfy({ $0.text == both }) {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(heard.map(\.text) == [both, both])
    // Stop goes by these records and asks nobody.
    #expect(b.run.records().all.filter { $0.role == "near" && $0.group }.count == 2)
    b.kill()
    await until { programs.made.withLock { $0.allSatisfy { $0.signals == [SIGTERM] } } }
    await until { !b.run.records().all.contains { $0.role == "near" } }
    withExtendedLifetime(doors) {}
  }

  @Test("link.switch: at this Mac too a relay is tried first, and only then the daemon hears of it")
  func aChoiceAtThisMac() async throws {
    let (link, log) = (StubLauncher(), Lines())
    func view(_ choice: String, _ rev: Int) -> String {
      #"{"choice":"\#(choice)","rev":\#(rev),"relays":[{"kind":"own","url":"https://own.example/"}],"freeOn":false,"ownOn":true,"spent":false}"#
    }
    let results = [
      "daemon.link_seen": view("auto", 4), "daemon.link_choose": view("own", 5),
    ]
    let b = try HostBench(daemon(missing: "nothing", results, log), link: link)
    let (core, keeper) = (b.core, try #require(b.keeper))
    await core.begin()
    await b.running()
    await #expect(throws: HelperFailure.self) { try await core.connect(by: .own) }
    let own = LinkOwn(url: "https://own.example/", month: "2026-12", bytes: 0, limit: 100)
    await keeper.admit(LinkAdmitParams(devices: [], own: own))
    await until {
      b.run.records().all.contains { $0.role == "link" } && keeper.view?.rev == 4
    }
    func probed(_ answers: Bool) async throws {
      for await line in link.last.far.lines {
        guard let probe = try JSONDecoder().decode(LinkOrder.self, from: line).probe else {
          continue
        }
        #expect(probe.relay == LinkRelay(kind: .own, url: own.url))
        let report = LinkReport(probed: .init(n: probe.n, answers: answers))
        link.last.far.send(try JSONEncoder().encode(report))
        return
      }
    }
    let first = Task { try await core.connect(by: .own) }
    try await probed(false)
    let failure = await #expect(throws: HelperFailure.self) { try await first.value }
    #expect(failure?.message == "our relay does not answer. Nothing was changed")
    #expect(keeper.view?.choice == .auto)
    let second = Task { try await core.connect(by: .own) }
    try await probed(true)
    try await second.value
    #expect(keeper.view?.choice == .own && keeper.view?.rev == 5)
    await until { log.text.contains("daemon.link_choose") }
    #expect(log.text.components(separatedBy: "daemon.link_choose").count == 2, "asked once")
    b.kill()
  }

  @Test func aRevocationWaitsUntilTheDaemonHasSaidThatItKnows() async throws {
    // It misses the first time, as one that falls at that moment does.
    let log = Lines()
    let results = [
      "daemon.status": status(), "device_revoke": #"{"ok":true}"#,
      "device_list": #"{"devices":[]}"#,
    ]
    let b = try HostBench(daemon(missing: "device_revoke", results, log))
    let (core, clock) = (b.core, b.clock)
    try await core.revoke("dev_01JZ0000000000000000000000")
    #expect(core.service.enrolment.isRevoked("dev_01JZ0000000000000000000000"))
    var devices = await core.devices()
    #expect(
      devices.paired == nil && devices.pending.map(\.id) == ["dev_01JZ0000000000000000000000"])
    await core.begin()
    await until { log.text.contains("device_revoke") && clock.waits(10) }
    #expect(!core.service.enrolment.pendingRevocations.isEmpty)
    clock.advance(10)
    // The next look tells it again, and does not wait for it.
    while !core.service.enrolment.pendingRevocations.isEmpty {
      #expect(await core.look().state == .serving)
    }
    devices = await core.devices()
    #expect(devices == HostDevices(paired: [], pending: []))
    #expect(core.service.enrolment.isRevoked("dev_01JZ0000000000000000000000"))
    b.kill()
  }

  /// VK-2: with the last device that opens the vault goes more than the device, and the owner reads that first.
  @Test func beforeTheLastDeviceThatOpensTheVaultGoesTheOwnerReadsWhatThatCloses() {
    let phone = HostDevices.Device(id: "dev_1", name: "Phone", canApprove: true, opensVault: true)
    var mac = HostDevices.Device(id: "dev_2", name: "Mac", canApprove: true)
    var devices = HostDevices(paired: [phone, mac], pending: [])
    #expect(devices.revocationWords(phone).contains("the last device that opens your vault"))
    #expect(!devices.revocationWords(mac).contains("vault"))
    mac.opensVault = true
    devices.paired = [phone, mac]
    #expect(!devices.revocationWords(phone).contains("vault"))
    // One that was revoked while the daemon was away opens nothing any more.
    devices = HostDevices(paired: [phone], pending: [mac])
    #expect(devices.revocationWords(phone).contains("vault"))
    devices = HostDevices(pending: [])
    #expect(devices.revocationWords(phone).contains("vault"))
  }

  /// The daemon answers for its status and then not for the revocation.
  @Test func aRevocationHoldsUpNoLookAndKeepsNoOldAnswer() async throws {
    let log = Lines()
    let b = try HostBench(daemon(missing: "device_revoke", ["daemon.status": status()], log))
    let (core, clock) = (b.core, b.clock)
    await core.begin()
    await b.running()
    try core.service.enrolment.deviceRevoked(
      "dev_01JZ0000000000000000000000", keyIds: [], isPending: true)
    let isDone = Mutex(false)
    let look = Task {
      defer { isDone.withLock { $0 = true } }
      return await core.look()
    }
    await until { log.text.contains("device_revoke") && clock.waits(10) }
    for _ in 0..<2000 where !isDone.withLock({ $0 }) { await Task.yield() }
    #expect(isDone.withLock { $0 }, "the look waits for the revocation")
    b.kill()
    let view = await look.value
    #expect(view.pendingRevocations == ["dev_01JZ0000000000000000000000"])
    for await now in await core.supervisor.conditions() where now == .retrying { break }
    #expect(await core.look().state == .retrying)
    await core.end()
  }

  @Test func aRevokedDeviceIsNotAmongThePaired() async throws {
    let id = { (n: Int) in "dev_01JZ000000000000000000000\(n)" }
    let row = { (n: Int, state: String) in
      #"{"id":"\#(id(n))","name":"D\#(n)","kind":"phone","state":"\#(state)","canApprove":true,"hostInstalled":false,"presence":"idle"}"#
    }
    let rows = [row(1, "enrolled"), row(2, "revoked"), row(3, "enrolled")].joined(separator: ",")
    let b = try HostBench(daemon([answer(1, #"{"devices":[\#(rows)]}"#)]))
    // The daemon itself had this one revoked here, and its list is behind.
    try b.core.service.enrolment.deviceRevoked(id(3), keyIds: [])
    await b.core.begin()
    await b.running()
    let devices = await b.core.devices()
    #expect(devices.paired?.map(\.name) == ["D1"])
    #expect(devices.pending.isEmpty)
    b.kill()
  }

  @Test func whatToEndIsKnownOnlyWhileTheDaemonSaysIt() async throws {
    let item = #"{"step":4,"kind":"suite","name":"Mail","where":"its security page"}"#
    let b = try HostBench(daemon([answer(1, #"{"items":[\#(item)]}"#)]))
    await #expect(throws: (any Error).self) { try await b.core.losses() }
    await b.core.begin()
    await b.running()
    let losses = try await b.core.losses()
    #expect(losses.map(\.name) == ["Mail"] && losses.map(\.where) == ["its security page"])
    b.kill()
  }

  @Test func aResumeWithoutAnAnswerIsLookedUpFirst() async throws {
    for paused in [false, true] {
      let log = Lines()
      let results = ["daemon.status": status(paused: paused)]
      let b = try HostBench(daemon(missing: "daemon.resume", results, log))
      let (core, clock) = (b.core, b.clock)
      await core.begin()
      await b.running()
      async let result = Result { try await core.resume() }
      await until { log.text.contains("daemon.resume") && clock.waits(10) }
      clock.advance(10)
      switch await result {
      case .success(let isResumed): #expect(isResumed && !paused)
      case .failure(let failure):
        #expect((failure as? HelperFailure)?.code == .outcomeUnknown && paused)
      }
      b.kill()
    }
  }

  /// What the owner read after a restore while the daemon was away is said before it is asked to go on (R-564).
  @Test func aResumeSaysFirstWhichRestoreTheOwnerHasRead() async throws {
    for read in [nil, 9] {
      let log = Lines()
      let results = [
        "daemon.restore_seen": #"{"ok":true}"#, "daemon.resume": #"{"ok":true}"#,
        "daemon.status": status(),
      ]
      let b = try HostBench(daemon(missing: "nothing.at.all", results, log))
      try b.state.change { $0.acceptedRestore = read }
      await b.core.begin()
      await b.running()
      #expect(try await b.core.resume())
      await until { log.text.contains("daemon.resume") }
      let lines = log.text.split(separator: "\n")
      let seen = lines.firstIndex { $0.contains("daemon.restore_seen") && $0.contains("9") }
      let resumed = lines.firstIndex { $0.contains("daemon.resume") }
      #expect((seen == nil) == (read == nil))
      if let seen, let resumed { #expect(seen < resumed) }
      b.kill()
    }
  }

  @Test func afterAStopItStartsOnlyWithTheOwnersWordAndPaused() async throws {
    let refused = try HostBench(StubLauncher(), says: false)
    try refused.run.markStopped()
    await refused.core.begin()
    #expect(refused.core.isStopped)
    #expect(try await refused.core.startAgain() == false)
    #expect(refused.core.isStopped)

    let launcher = StubLauncher()
    let b = try HostBench(launcher)
    try b.run.markStopped()
    await b.core.begin()
    #expect(launcher.count == 0)
    #expect(try await b.core.startAgain())
    await until { launcher.count == 1 }
    #expect(b.launchd.calls.withLock { $0 } == ["enable our.job"])
    #expect(!b.core.isStopped)
    let mark = b.run.folder.appending(path: "start-paused").path()
    #expect(fileFacts(mark)?.mode == 0o600)
    launcher.last.end(DaemonExit(code: 0))
  }

  @Test func aStartAtLoginThatStaysOffIsSaid() async throws {
    let b = try HostBench(StubLauncher())
    try b.run.markStopped()
    b.launchd.job.withLock { $0.obeys = false }
    await #expect(throws: HelperFailure.self) { try await b.core.startAgain() }
    #expect(b.core.isStopped)
  }
}

/// `xinu-stop` as the menu sees it, with the very same core and no process of its own.
private final class ToolInside: StopTool {
  private let core: StopCore
  private let known = AsyncStream.makeStream(of: Void.self)
  private let ended = AsyncStream.makeStream(of: Void.self)
  private let work = Mutex<Task<Bool, Never>?>(nil)
  init(_ core: StopCore) {
    self.core = core
    let (known, ended) = (known.continuation, ended.stream)
    work.withLock {
      $0 = Task {
        await core.stop {
          known.finish()
          for await _ in ended {}
        }.isStopped
      }
    }
  }
  func noted() async { for await _ in known.stream {} }
  func goOn() { ended.continuation.finish() }
  func verdict() async -> Bool { await work.withLock { $0 }!.value }
}

@Suite("menu-stop") struct MenuStopTests {
  private func stop(_ child: Set<Int32>) async throws -> (HostBench, StubTable, StubDaemon) {
    let launcher = StubLauncher()
    let table = launcher.table
    let b = try HostBench(launcher, table: table)
    await b.core.begin()
    await until { launcher.count == 1 }
    // The clock below runs ahead of the disk, so the record has to be there first.
    await until { !b.run.records().all.isEmpty }
    let daemon = launcher.last
    table.rows.withLock { $0[7] = .init(start: 2, group: daemon.pid, obeys: child) }
    let core = StopCore(
      run: b.run, labels: ["our.job"], app: "/A.app", launchd: b.launchd, table: table,
      clock: b.clock)
    // The daemon ends when it is asked to, as a healthy one does. Its child stays.
    let host = b.core
    await finish(b.clock) { await host.stopEverything { ToolInside(core) } }
    return (b, table, daemon)
  }

  @Test func aChildThatOutlivesTheDaemonEndsByForce() async throws {
    let (b, table, daemon) = try await stop([SIGKILL])
    #expect(table.rows.withLock { $0.isEmpty })
    let signals = table.signals.withLock { $0 }
    #expect(signals.contains { $0.pid == 7 && $0.signal == SIGKILL })
    #expect(!signals.contains { $0.pid == daemon.pid && $0.signal == SIGKILL })
    // Xinu Host is the last to go.
    #expect(signals.last?.pid == getpid())
    #expect(b.run.mark == .stopped && b.core.stopMark == .stopped)
    #expect(b.run.records().all.isEmpty)
  }

  @Test func aChildThatStaysIsSaidInTheMenu() async throws {
    let (b, table, daemon) = try await stop([])
    #expect(b.core.stopMark == .incomplete)
    let view = await b.core.look()
    #expect(view.state == .stopIncomplete)
    #expect(view.rows.contains { $0.component == "daemon" && $0.weight == .critical })
    #expect(b.run.records().all.contains { $0.pid == daemon.pid })
    // The app lives on to say it.
    #expect(!table.signals.withLock { $0.contains { $0.pid == getpid() } })
    #expect(!b.launchd.calls.withLock { $0.contains("unload our.job") })
  }

  @Test func aToolThatCannotStartIsIncomplete() async throws {
    let launcher = StubLauncher()
    let b = try HostBench(launcher, table: launcher.table)
    await b.core.begin()
    await until { launcher.count == 1 }
    let host = b.core
    await finish(b.clock) { await host.stopEverything { throw CancellationError() } }
    #expect(b.core.stopMark == .incomplete)
    #expect(launcher.table.rows.withLock { $0.isEmpty })
  }

  /// guide.restart: the app ends in good order and comes back.
  @Test func aNewStartOfTheAppEndsTheDaemonFirst() async throws {
    let launcher = StubLauncher()
    let b = try HostBench(launcher, table: launcher.table)
    await b.core.begin()
    await until { launcher.count == 1 }
    let host = b.core
    #expect(await finish(b.clock) { await host.endForNewStart() })
    #expect(launcher.count == 1 && launcher.table.rows.withLock { $0.isEmpty })
    // Until the very end Stop finds the app.
    #expect(b.run.records().all.map(\.role) == ["host"] && b.run.mark == .none)
  }

  /// An app that ends like a fall while its build changes would be started in the middle of that.
  @Test func noNewStartWhileTheBuildChanges() async throws {
    let launcher = StubLauncher()
    let b = try HostBench(launcher, table: launcher.table)
    await b.core.begin()
    await until { launcher.count == 1 }
    let host = b.core
    let wasHeld = await finish(b.clock) {
      try? await host.supervisor.whileHeld { #expect(await host.endForNewStart() == false) }
    }
    #expect(wasHeld == true)
    #expect(await host.endForNewStart(), "and afterwards it may")
  }

  /// The app goes without the usual end, so nothing else would end this one.
  @Test func theLinkEndsBeforeTheNewStart() async throws {
    let (launcher, link) = (StubLauncher(), StubLauncher())
    let b = try HostBench(launcher, table: launcher.table, link: link)
    await b.core.begin()
    await b.keeper?.admit(LinkAdmitParams(devices: []))
    await until { launcher.count == 1 && link.count == 1 }
    let host = b.core
    #expect(await finish(b.clock) { await host.endForNewStart() })
    #expect(link.table.rows.withLock { $0.isEmpty })
    #expect(b.run.records().all.map(\.role) == ["host"])
  }

  /// guide.stop_in_restart: a Stop during the offered new start leaves everything stopped, a job of a node included.
  @Test func aStopDuringTheNewStartWins() async throws {
    let launcher = StubLauncher(obeys: [SIGKILL])
    let b = try HostBench(launcher, table: launcher.table)
    await b.core.begin()
    await until { launcher.count == 1 && !b.run.records().all.isEmpty }
    launcher.table.rows.withLock { $0[9] = .init(start: 3, group: 9, obeys: [SIGTERM, SIGKILL]) }
    try b.run.add(
      ProcessRecord(
        pid: 9, .init(seconds: 3, micros: 0, account: getuid()), role: "node", group: true,
        boot: launcher.table.boot()))
    let host = b.core
    let anew = Task { await host.endForNewStart() }
    // It waits for the daemon, which does not end when it is asked.
    await until { b.clock.sleepers > 0 }
    let core = StopCore(
      run: b.run, labels: ["our.job"], app: "/A.app", launchd: b.launchd, table: launcher.table,
      clock: b.clock)
    await finish(b.clock) { await host.stopEverything { ToolInside(core) } }
    #expect(await finish(b.clock) { await anew.value } == false)
    #expect(!b.core.mayStartAnew && b.run.mark == .stopped)
    #expect(launcher.table.rows.withLock { $0.isEmpty })
    await b.core.supervisor.start()
    #expect(launcher.count == 1)
    #expect(await b.core.supervisor.condition == .stopped)
    #expect(await host.endForNewStart() == false)
  }

  @Test func theToolIsFollowedToItsEnd() async throws {
    let shell = URL(filePath: "/bin/sh")
    let good = try StopProcess(shell, ["-c", "echo noted; cat >/dev/null; exit 0"])
    await good.noted()
    good.goOn()
    #expect(await good.verdict())
    let bad = try StopProcess(shell, ["-c", "exit 1"])
    await bad.noted()
    bad.goOn()
    #expect(await bad.verdict() == false)
    #expect(throws: (any Error).self) { try StopProcess(URL(filePath: "/no/such/tool"), []) }
  }
}
