import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

private final class Memory: SecretVault, StateStorage {
  private let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] { [] }
  func load() throws -> Data? { try read("state") }
  func save(_ data: Data) throws { try write("state", data) }
}

private struct Quiet: MacFacts, SleepBlocking, Notifying, Permissions, CommandRunner, OwnerPrompts {
  var yes = true
  func session() -> SessionState {
    SessionState(loggedIn: true, onConsole: true, locked: false, displayOn: true, lidClosed: nil)
  }
  func bootTime() -> Int { 1 }
  func macosBuild() -> String { "test" }
  func loadPerCore() -> Double { 0 }
  func freeDiskBytes() -> Int { 1 }
  func block(_ name: String, seconds: Int) -> UInt32? { 1 }
  func release(_ id: UInt32) {}
  func show(title: String, text: String) async -> Bool { true }
  func status(_ namespace: String) -> Permission { .notAsked }
  func ask(_ namespace: String) async -> Bool { false }
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? { nil }
  func confirm(_ question: OwnerQuestion) async throws -> Bool { yes }
}

/// A daemon in shell: it greets, then gives each later line the next answer.
private func daemon(_ answers: [String]) -> Launcher {
  let all = answers.map { "read line <&3; echo '\($0)' >&3" }.joined(separator: "\n")
  return shell(
    """
    echo '{"jsonrpc":"2.0","id":1,"method":"system.health","params":{"schemaVersion":1}}' >&3
    read line <&3
    \(all)
    while read line <&3; do :; done
    """)
}

private func answer(_ id: Int, _ result: String) -> String {
  "{\"jsonrpc\":\"2.0\",\"id\":\(id),\"result\":\(result)}"
}

private struct Bench {
  let core: HostCore
  let clock = TestClock()
  let launchd = StubLaunchd()
  let scratch: Scratch
  let run: RunFolder

  init(_ launcher: any DaemonLaunching, says yes: Bool = true) throws {
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    let quiet = Quiet(yes: yes)
    let memory = Memory()
    let state = try StateBox(storage: memory)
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
        posture: { monitor.postureRows() }, dates: { monitor.dateRows() }, wantsEnclave: true))
    core = HostCore(
      .init(
        service: service, monitor: monitor, state: state, clock: clock, run: run,
        table: SystemProcesses(), launchd: launchd, launcher: launcher, isOurs: { true },
        notices: quiet, labels: ["our.job"]))
  }

  func running() async {
    for await now in await core.supervisor.conditions() where now == .running { return }
  }
  func kill() {
    for one in run.records() where one.role == "daemon" { Darwin.kill(-one.pid, SIGKILL) }
  }
}

private let status =
  #"{"serving":true,"port":1,"paused":true,"epoch":4,"counts":{},"components":[{"component":"module.x","state":"degraded","detail":"It fell."}]}"#

@Suite("host-core") struct HostCoreTests {
  @Test func theStartedDaemonIsGreetedAndAsked() async throws {
    let b = try Bench(daemon([answer(1, status), answer(2, status)]))
    await b.core.begin()
    await b.running()
    #expect(Set(b.run.records().map(\.role)) == ["host", "daemon"])
    #expect(await b.core.status()?.paused == true)
    let rows = await b.core.rows()
    #expect(rows.contains { $0.component == "daemon" && $0.state == "ok" })
    #expect(rows.contains { $0.component == "module.x" && $0.sentence == "It fell." })
    b.kill()
  }

  @Test func aPauseIsSaidOnlyOnTheDaemonsWord() async throws {
    let b = try Bench(daemon([answer(1, #"{"ok":true}"#), "nothing"]))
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

  @Test func afterAStopItStartsOnlyWithTheOwnersWordAndPaused() async throws {
    let refused = try Bench(StubLauncher(), says: false)
    try refused.run.markStopped()
    await refused.core.begin()
    #expect(refused.core.isStopped)
    #expect(try await refused.core.startAgain() == false)
    #expect(refused.core.isStopped)

    let launcher = StubLauncher()
    let b = try Bench(launcher)
    try b.run.markStopped()
    await b.core.begin()
    #expect(launcher.count == 0)
    #expect(try await b.core.startAgain())
    await until { launcher.count == 1 }
    #expect(b.launchd.calls.withLock { $0 } == ["enable our.job"])
    let mark = b.run.folder.appending(path: "start-paused").path()
    #expect(fileFacts(mark)?.mode == 0o600)
    launcher.last.end(DaemonExit(code: 0))
  }
}
