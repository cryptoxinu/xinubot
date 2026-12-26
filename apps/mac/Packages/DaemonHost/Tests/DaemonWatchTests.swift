import CryptoKit
import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

private final class Vault: SecretVault, StateStorage {
  private let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] { [] }
  func load() throws -> Data? { try read("state") }
  func save(_ data: Data) throws { try write("state", data) }
}

/// What the watch sees and does, without a daemon.
private final class Scene: Sendable {
  struct Now {
    var state = HostState.serving
    var hasAnswered = true
    var atWork: Int? = 0
    var pid: Int32? = 100
    var bytes = 100_000_000
    var replaced: [Int32] = []
    var ports: [[String]?] = []
    var pushes: [String] = []
    var apple: Int? = 200
    var notices: [String] = []
    var commands: [String] = []
    var lsof = CommandResult(status: 1, output: "")
  }
  let now = Mutex(Now())
  func set(_ change: (inout Now) -> Void) { now.withLock { change(&$0) } }
  func get<T: Sendable>(_ part: (Now) -> T) -> T { now.withLock { part($0) } }
}
extension Scene: AlarmSending, Notifying, CommandRunner {
  func send(_ request: AlarmRequest) async -> Int? {
    let words = String(decoding: request.body, as: UTF8.self)
    return now.withLock { now in
      now.pushes.append(words.contains("again") ? "back" : "down")
      return now.apple
    }
  }
  func show(title: String, text: String) async -> Bool {
    set { $0.notices.append(title) }
    return true
  }
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    now.withLock { now in
      now.commands.append(([path] + arguments).joined(separator: " "))
      return path.hasSuffix("lsof") ? now.lsof : CommandResult(status: 0, output: "main thread")
    }
  }
}

private struct Bench {
  let scene = Scene()
  let clock = TestClock()
  let scratch: Scratch
  let watch: DaemonWatch
  var logs: URL { scratch.url.appending(path: "logs") }

  init() throws {
    let scratch = try Scratch()
    self.scratch = scratch
    let (vault, scene, clock) = (Vault(), scene, clock)
    let state = try StateBox(storage: vault)
    try state.change {
      $0.alarmDevices = [.init(token: "abcd", environment: "production", topic: "app")]
    }
    let key = P256.Signing.PrivateKey().pemRepresentation
    let secret = ["keyId": "ABCDEFGHIJ", "teamId": "ABCDE12345", "key": key]
    try vault.write("push.apns", JSONEncoder().encode(secret))
    let run = RunFolder(data: scratch.url)
    try run.add(.init(pid: 100, startedAt: 1, role: "daemon", group: true))
    try scratch.write("logs/daemon.log", "the last line\n")
    let logs = scratch.url.appending(path: "logs")
    watch = DaemonWatch(
      .init(
        look: {
          scene.get { now in
            let status = DaemonStatus(
              serving: true, port: 0, paused: false, epoch: 1, counts: [:], atWork: now.atWork)
            return HostView(
              state: now.state, status: now.state == .serving ? status : nil,
              hasAnswered: now.hasAnswered, inputs: .init())
          }
        },
        pid: { scene.get(\.pid) },
        replace: { pid in
          scene.set {
            $0.replaced.append(pid)
            $0.pid = pid + 1
          }
        }, sawPorts: { ports in scene.set { $0.ports.append(ports) } },
        bell: AlarmBell(
          state: state, secrets: Secrets(vault: vault), clock: clock, sender: scene),
        notes: WatchNotes(logs: logs, commands: scene),
        ports: OpenPorts(run: run, commands: scene), notices: scene, clock: clock,
        use: { _ in ProcessUse(bytes: scene.get(\.bytes), processorSeconds: 1) }))
  }

  /// So many looks, one every 30 seconds.
  func look(_ times: Int = 1) async {
    for _ in 0..<times {
      clock.advance(DaemonWatch.every)
      await watch.look()
    }
  }
  func notes() throws -> [String] {
    try FileManager.default.contentsOfDirectory(atPath: logs.path(percentEncoded: false))
      .filter { $0.hasPrefix("replaced-") }.sorted()
  }
}

@Suite("watch") struct DaemonWatchTests {
  @Test func aDaemonThatHangsIsReplacedAndItIsWrittenDownWhy() async throws {
    let b = try Bench()
    b.scene.set { $0.state = .silent }
    await b.look(3)
    // One answer in between is enough.
    b.scene.set { $0.state = .serving }
    await b.look()
    b.scene.set { $0.state = .silent }
    await b.look(3)
    #expect(b.scene.get(\.replaced).isEmpty)
    await b.look()
    #expect(b.scene.get(\.replaced) == [100])
    let name = try #require(try b.notes().first)
    let file = b.logs.appending(path: name)
    let text = try String(contentsOf: file, encoding: .utf8)
    for part in ["did not answer", "95 MB", "main thread", "the last line"] {
      #expect(text.contains(part))
    }
    let facts = try FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false))
    #expect(facts[.posixPermissions] as? Int == 0o600)
    // The next one begins without a mark against it.
    await b.look(3)
    #expect(b.scene.get(\.replaced) == [100])
  }

  @Test func aLongStartIsNoHang() async throws {
    let b = try Bench()
    b.scene.set { ($0.state, $0.hasAnswered) = (.silent, false) }
    await b.look(29)
    #expect(b.scene.get(\.replaced).isEmpty)
    await b.look()
    #expect(b.scene.get(\.replaced) == [100])
  }

  @Test(arguments: [HostState.starting, .stopping, .stopped, .retrying, .down("x"), .notOurs])
  func whatDoesNotServeIsNotJudged(state: HostState) async throws {
    let b = try Bench()
    b.scene.set { ($0.state, $0.bytes) = (state, 3_000_000_000) }
    await b.look(40)
    #expect(b.scene.get(\.replaced).isEmpty)
  }

  @Test func aDaemonThatSwellsWaitsForItsWork() async throws {
    let b = try Bench()
    b.scene.set { ($0.bytes, $0.atWork) = (500_000_000, 1) }
    await b.look(30)
    // An older daemon does not say what it does, so it is left alone.
    b.scene.set { $0.atWork = nil }
    await b.look()
    #expect(b.scene.get(\.replaced).isEmpty)
    b.scene.set { $0.atWork = 0 }
    await b.look()
    #expect(b.scene.get(\.replaced) == [100])
    // A short peak is none.
    await b.look(9)
    b.scene.set { $0.bytes = 1 }
    await b.look()
    b.scene.set { $0.bytes = 500_000_000 }
    await b.look(10)
    #expect(b.scene.get(\.replaced) == [100])
    // Far too much waits for nothing.
    b.scene.set { ($0.bytes, $0.atWork) = (1_200_000_000, 3) }
    await b.look()
    #expect(b.scene.get(\.replaced) == [100, 101])
  }

  @Test func afterSixTimesInADayItIsLeftAloneAndTheOwnerHearsOfIt() async throws {
    let b = try Bench()
    b.scene.set { $0.state = .silent }
    await b.look(6 * 4)
    #expect(b.scene.get(\.replaced).count == 6)
    #expect(b.scene.get(\.pushes).isEmpty)
    await b.look(40)
    #expect(b.scene.get(\.replaced).count == 6)
    #expect(b.scene.get(\.notices) == ["Xinu Bot is in trouble"])
    #expect(b.scene.get(\.pushes) == ["down"])
    #expect(try b.notes().count == WatchNotes.most)
    // A day later it is tried again.
    b.clock.advance(DaemonWatch.day)
    await b.look()
    #expect(b.scene.get(\.replaced).count == 7)
    b.scene.set { $0.state = .serving }
    await b.look()
    #expect(b.scene.get(\.pushes) == ["down", "back"])
  }

  @Test func aDaemonThatStaysDownIsRungOnce() async throws {
    let b = try Bench()
    b.scene.set { ($0.state, $0.pid, $0.apple) = (.down("It fell."), nil, nil) }
    await b.look(3)
    // Nobody was reached, so it is tried again, and not every half minute.
    #expect(b.scene.get(\.pushes) == ["down"])
    b.scene.set { $0.apple = 200 }
    await b.look(40)
    #expect(b.scene.get(\.pushes) == ["down", "down"])
    b.scene.set { ($0.state, $0.pid) = (.serving, 100) }
    await b.look(3)
    #expect(b.scene.get(\.pushes) == ["down", "down", "back"])
  }

  @Test func whatTheOwnerStoppedRingsNobody() async throws {
    let b = try Bench()
    b.scene.set { ($0.state, $0.pid) = (.stopped, nil) }
    await b.look(40)
    // Another program holds the port for a moment, and then for long.
    b.scene.set { $0.state = .busy(.port) }
    await b.look(20)
    #expect(b.scene.get(\.pushes).isEmpty)
    await b.look()
    #expect(b.scene.get(\.pushes) == ["down"])
  }

  /// `open.ports`
  @Test func thePortsOfOursAreAskedForNowAndThen() async throws {
    let b = try Bench()
    b.scene.set {
      $0.lsof = CommandResult(
        status: 0, output: "p100\nf12\nn127.0.0.1:47615\nn[::1]:47615\nn*:47615\nn192.0.2.2:80\n")
    }
    await b.look(29)
    #expect(b.scene.get(\.ports) == [["*:47615", "192.0.2.2:80"]])
    let asked = b.scene.get(\.commands)
    #expect(asked == ["/usr/sbin/lsof -nP -a -iTCP -sTCP:LISTEN -g 100 -Fn"])
    b.scene.set { $0.lsof = CommandResult(status: 1, output: "") }
    await b.look(2)
    #expect(b.scene.get(\.ports).last == .some([]))
    b.scene.set { $0.lsof = CommandResult(status: 1, output: "not allowed") }
    await b.look(30)
    #expect(b.scene.get(\.ports).last == .some(nil))
  }

  @Test func theFiguresOfAProcessAreRead() throws {
    let own = try #require(ProcessUse.of(getpid()))
    #expect(own.bytes > 1_000_000 && own.processorSeconds > 0)
    #expect(ProcessUse.of(Int32.max) == nil)
  }

  /// A real socket of this process, asked for as the watch asks.
  @Test func aRealOpenPortIsSeen() async throws {
    let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    defer { close(socket) }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    #expect(bound == 0 && listen(socket, 1) == 0)
    let scratch = try Scratch()
    let run = RunFolder(data: scratch.url)
    try run.add(.init(pid: getpgrp(), startedAt: 1, role: "daemon", group: true))
    let found = await OpenPorts(run: run, commands: SystemCommands()).read()
    #expect(found?.contains { $0.hasPrefix("*:") } == true)
  }
}
