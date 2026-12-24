import Foundation
import HelperCore
import HelperTestSupport
import LinkCore
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import DaemonHost

private final class Memory: SecretVault, StateStorage, CommandRunner {
  let items = Mutex<[String: Data]>([:])
  /// The program was built with the library.
  let isBuilt = Mutex(true)
  let breaks = Mutex(false)
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] { [] }
  func load() throws -> Data? { try read("state") }
  func save(_ data: Data) throws {
    if breaks.withLock({ $0 }) { throw CocoaError(.fileWriteUnknown) }
    try write("state", data)
  }
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    CommandResult(status: isBuilt.withLock { $0 } ? LinkExit.done : LinkExit.notBuilt, output: "")
  }
}

private struct Bench {
  let clock = TestClock()
  let launcher = StubLauncher()
  let memory: Memory
  let scratch: Scratch
  let run: RunFolder
  let state: StateBox
  let keeper: LinkKeeper
  let list = LinkAdmitParams(devices: [LinkKeys.publicKey(of: LinkKeys.newSecret())!])

  init(_ memory: Memory = Memory()) async throws {
    self.memory = memory
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    state = try StateBox(storage: memory)
    var parts = LinkKeeper.Parts(
      program: "/bin/x", data: scratch.url, isOurs: { true }, state: state,
      secrets: Secrets(vault: memory), commands: memory, run: run, table: launcher.table,
      clock: clock)
    parts.launcher = launcher
    keeper = LinkKeeper(parts)
    await keeper.look()
  }

  /// The orders that the program got, one by one.
  func orders(_ count: Int) async throws -> [LinkOrder] {
    var orders: [LinkOrder] = []
    for await line in launcher.last.far.lines {
      orders.append(try JSONDecoder().decode(LinkOrder.self, from: line))
      if orders.count == count { break }
    }
    return orders
  }
  func say(_ report: LinkReport) throws { launcher.last.far.send(try JSONEncoder().encode(report)) }

  func stopped() async {
    let ending = Task { await keeper.stop() }
    await until { [clock] in clock.waits(LinkKeeper.orderly) }
    clock.advance(LinkKeeper.orderly)
    await ending.value
  }
}

@Suite("link.keeper") struct LinkKeeperTests {
  @Test func nothingRunsBeforeTheDaemonHasSaidWhoMayCall() async throws {
    let b = try await Bench()
    #expect(b.launcher.count == 0 && b.keeper.health == .waiting)
    #expect(throws: HelperFailure.self) { try b.keeper.place() }
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    let first = try #require(try await b.orders(1).first)
    #expect(first.allow == b.list && first.choose == true && first.relays == nil)
    let key = try #require(b.memory.items.withLock { $0["link.host"] })
    #expect(first.start?.key == base64url(key))
    #expect(first.start?.gateway.hasSuffix("/run/gateway.sock") == true)
    #expect(first.start?.pairing.hasSuffix("/run/pairing.sock") == true)
    #expect(b.run.records().all.map(\.role) == ["link"])
    await b.stopped()
    #expect(b.run.records().all.isEmpty && b.launcher.last.signals == [SIGTERM])
  }

  @Test func theFreeRelayIsChosenOnceAndTheCodeNamesIt() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    let relay = LinkRelay(kind: .free, url: "https://relay.example")
    try b.say(LinkReport(chosen: relay))
    #expect(try await b.orders(2).last == LinkOrder(relays: [relay]))
    #expect(b.state.now.freeRelay == relay.url)
    let id = LinkKeys.publicKey(of: try #require(b.memory.items.withLock { $0["link.host"] }))!
    try b.say(LinkReport(ready: .init(id: id), state: .init(free: true)))
    await until { b.keeper.health == .on }
    #expect(try b.keeper.place() == LinkPlace(id: id, relays: [relay]))
    try b.say(LinkReport(state: .init(free: false)))
    await until { b.keeper.health == .noRelay }
    #expect(throws: HelperFailure.self) { try b.keeper.place() }
    // The next one starts on the same relay, with the last list.
    b.launcher.last.end(DaemonExit(code: nil))
    await until { b.launcher.count == 2 }
    let again = try #require(try await b.orders(1).first)
    #expect(again.relays == [relay] && again.choose == nil && again.allow == b.list)
    await b.stopped()
  }

  @Test("link.killed: started again at once, but five times in ten minutes at most")
  func restarts() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    for (n, pause) in [0.0, 1, 2, 4].enumerated() {
      await until { b.launcher.count == n + 1 }
      b.launcher.last.end(DaemonExit(code: nil))
      guard pause > 0 else { continue }
      await until { b.clock.waits(pause) }
      b.clock.advance(pause)
    }
    await until { b.launcher.count == 5 }
    b.launcher.last.end(DaemonExit(code: 1))
    await until { b.clock.waits(4) }
    b.clock.advance(4)
    await until { b.keeper.health == .down }
    #expect(b.launcher.count == 5)
    await until { b.clock.sleepers == 1 }
    b.clock.advance(LinkKeeper.window)
    await until { b.launcher.count == 6 }
    await b.stopped()
  }

  @Test("SEC-129: isolated stays isolated, over restarts too, until it is taken back")
  func isolation() async throws {
    let memory = Memory()
    let b = try await Bench(memory)
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    let ending = Task { try await b.keeper.isolate() }
    await until { b.clock.waits(LinkKeeper.orderly) }
    #expect(b.keeper.health == .isolated)
    b.clock.advance(LinkKeeper.orderly)
    try await ending.value
    await b.keeper.admit(b.list)
    #expect(b.launcher.count == 1 && b.keeper.health == .isolated)
    #expect(throws: HelperFailure.self) { try b.keeper.place() }

    let next = try await Bench(memory)
    await next.keeper.admit(next.list)
    await next.keeper.stop()
    await next.keeper.admit(next.list)
    #expect(next.launcher.count == 0 && next.keeper.health == .isolated)
    try await next.keeper.rejoin()
    await until { next.launcher.count == 1 }
    #expect(next.keeper.health == .starting)
    await next.stopped()
  }

  @Test("SEC-129: access is cut also when that cannot be written down, and the owner is told")
  func isolationWithoutAKeychain() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    b.memory.breaks.withLock { $0 = true }
    let ending = Task { try await b.keeper.isolate() }
    await until { b.clock.waits(LinkKeeper.orderly) }
    b.clock.advance(LinkKeeper.orderly)
    await #expect(throws: (any Error).self) { try await ending.value }
    await b.keeper.admit(b.list)
    #expect(b.launcher.count == 1 && b.keeper.health == .isolated)
  }

  @Test func whatTheOwnerStoppedIsNotStarted() async throws {
    let b = try await Bench()
    try b.run.markStopped()
    await b.keeper.admit(b.list)
    #expect(b.launcher.count == 0)
  }

  @Test func aBuildWithoutTheLibraryStartsNothingAndNamesNoPlace() async throws {
    let memory = Memory()
    memory.isBuilt.withLock { $0 = false }
    let b = try await Bench(memory)
    await b.keeper.admit(b.list)
    #expect(b.launcher.count == 0 && b.keeper.health == nil)
    #expect(try b.keeper.place() == nil)
  }
}
