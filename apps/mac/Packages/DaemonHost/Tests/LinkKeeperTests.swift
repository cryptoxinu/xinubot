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
  /// What the program answers when it is asked for the library. Nil when it gives no answer in time.
  let check = Mutex<Int32?>(LinkExit.done)
  let checks = Mutex(0)
  /// The program in the app is as it was signed.
  let isOurs = Mutex(true)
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
    checks.withLock { $0 += 1 }
    return check.withLock { $0 }.map { CommandResult(status: $0, output: "") }
  }
}

private struct Bench {
  let clock = TestClock()
  let launcher: StubLauncher
  let memory: Memory
  let scratch: Scratch
  let run: RunFolder
  let state: StateBox
  let keeper: LinkKeeper
  let list = LinkAdmitParams(devices: [LinkKeys.publicKey(of: LinkKeys.newSecret())!])

  init(
    _ memory: Memory = Memory(), obeys: Set<Int32> = [SIGTERM, SIGKILL], looks: Bool = true
  ) async throws {
    self.memory = memory
    launcher = StubLauncher(obeys: obeys)
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    state = try StateBox(storage: memory)
    var parts = LinkKeeper.Parts(
      program: "/bin/x", data: scratch.url, isOurs: { memory.isOurs.withLock { $0 } },
      state: state,
      secrets: Secrets(vault: memory), commands: memory, run: run, table: launcher.table,
      clock: clock)
    parts.launcher = launcher
    keeper = LinkKeeper(parts)
    if looks { await keeper.look() }
  }

  func pass(_ seconds: Double) async {
    await until { [clock] in clock.waits(seconds) }
    clock.advance(seconds)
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

  @Test(
    "link.path: the daemon's word that nobody gets in ends the link and is what the owner reads")
  func theDaemonCouldNotOpenItsSide() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 && !b.run.records().all.isEmpty }
    var off = b.list
    off.off = "The path is too long."
    let ending = Task { [off] in await b.keeper.admit(off) }
    await b.pass(LinkKeeper.orderly)
    await ending.value
    #expect(b.run.records().all.isEmpty && b.keeper.health == .off("The path is too long."))
    let failure = #expect(throws: HelperFailure.self) { try b.keeper.place() }
    #expect(failure?.code == .conflict && failure?.message == "The path is too long.")
    // Its next list is as ever, and so is the link.
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 2 }
    #expect(b.keeper.health == .starting)
    await b.stopped()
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

  @Test("link.relays: the code names both relays, and the daemon hears how each stands")
  func bothRelays() async throws {
    let b = try await Bench()
    let told = Mutex<[LinkSeen]>([])
    let own = LinkRelay(kind: .own, url: "https://own.example/")
    await b.keeper.tells { seen in
      told.withLock { $0.append(seen) }
      return LinkView(
        choice: .auto, rev: 7, relays: [own], freeOn: seen.freeOn, ownOn: seen.ownOn, spent: false)
    }
    var list = b.list
    list.own = LinkOwn(url: own.url, month: "2026-12", bytes: 5, limit: 100)
    try b.state.change { $0.freeRelay = "https://free.example/" }
    await b.keeper.admit(list)
    await until { b.launcher.count == 1 }
    let first = try #require(try await b.orders(1).first)
    #expect(first.allow == list && first.relays?.map(\.kind) == [.free])
    let id = LinkKeys.publicKey(of: try #require(b.memory.items.withLock { $0["link.host"] }))!
    try b.say(LinkReport(ready: .init(id: id), state: .init(own: true, free: false)))
    await until { b.keeper.health == .on }
    #expect(
      try b.keeper.place()?.relays == [LinkRelay(kind: .free, url: "https://free.example/"), own])
    await until { told.withLock { $0.last?.ownOn } == true }
    let month = LinkMonth(month: "2026-12", bytes: 60, limit: 200)
    try b.say(LinkReport(month: month))
    await until { told.withLock { $0.last?.month } == month }
    #expect(b.keeper.view?.rev == 7)
    // Connections come and go, and the daemon needs to hear of none.
    let count = told.withLock { $0.count }
    try b.say(LinkReport(state: .init(own: true, free: false, open: 3)))
    try b.say(
      LinkReport(state: .init(own: false, free: true, refused: true, clockOff: true)))
    await until { told.withLock { $0.count } == count + 1 }
    #expect(
      told.withLock { $0.last }
        == LinkSeen(
          free: "https://free.example/", freeOn: true, ownOn: false, ownRefused: true,
          clockOff: true, own: own.url, month: month)
    )
    // Another daemon knows nothing of it.
    await b.keeper.admit(list)
    await until { told.withLock { $0.count } == count + 2 }
    // What was counted at one relay says nothing of the next.
    list.own?.url = "https://next.example/"
    await b.keeper.admit(list)
    await until { told.withLock { $0.last }.map { $0.month == nil } == true }
    #expect(told.withLock { $0.last?.own } == "https://next.example/")
    // And what was on its way for the first one is not taken for the next.
    try b.say(LinkReport(month: month, monthOf: own.url))
    let next = LinkMonth(month: "2026-12", bytes: 7, limit: 200)
    try b.say(LinkReport(month: next, monthOf: "https://next.example/"))
    await until { told.withLock { $0.last?.month } == next }
    #expect(told.withLock { all in all.count { $0.own != own.url && $0.month == month } } == 0)
    // Without the program nobody is on any relay.
    b.launcher.last.end(DaemonExit(code: nil))
    await until { told.withLock { $0.last }.map { !$0.freeOn && !$0.ownOn } == true }
    await until { b.launcher.count == 2 }
    await b.stopped()
  }

  @Test("link.relays: what the daemon did not take is told again after a while, and then once")
  func toldAgain() async throws {
    let b = try await Bench()
    let calls = Mutex(0)
    let fails = Mutex(true)
    await b.keeper.tells { seen in
      calls.withLock { $0 += 1 }
      if fails.withLock({ $0 }) { throw CocoaError(.fileReadUnknown) }
      return LinkView(choice: .auto, rev: 3, relays: [], freeOn: seen.freeOn, spent: false)
    }
    await b.keeper.admit(b.list)
    await until { calls.withLock { $0 } == 1 && b.clock.waits(LinkKeeper.rest) }
    #expect(b.keeper.view == nil)
    fails.withLock { $0 = false }
    b.clock.advance(LinkKeeper.rest)
    await until { b.keeper.view?.rev == 3 }
    #expect(calls.withLock { $0 } == 2 && !b.clock.waits(LinkKeeper.rest))
    await b.stopped()
  }

  @Test("link.only: the place that a code names has the owner's choice in it")
  func choiceInThePlace() async throws {
    let b = try await Bench()
    let choice = Mutex(LinkChoice.free)
    let own = LinkRelay(kind: .own, url: "https://own.example/")
    await b.keeper.tells { seen in
      LinkView(
        choice: choice.withLock { $0 }, rev: 7, relays: [own], freeOn: seen.freeOn,
        ownOn: seen.ownOn, spent: false)
    }
    var list = b.list
    list.own = LinkOwn(url: own.url, month: "2026-12", bytes: 5, limit: 100, only: true)
    await b.keeper.admit(list)
    await until { b.launcher.count == 1 }
    let id = LinkKeys.publicKey(of: try #require(b.memory.items.withLock { $0["link.host"] }))!
    try b.say(LinkReport(ready: .init(id: id), state: .init(own: true)))
    await until { b.keeper.health == .on }
    #expect(try b.keeper.place() == LinkPlace(id: id, relays: [own], choice: .own))
    list.own?.only = nil
    await b.keeper.admit(list)
    await until { (try? b.keeper.place())?.choice == .free }
    // The automatic one goes without saying.
    choice.withLock { $0 = .auto }
    await b.keeper.admit(list)
    await until { (try? b.keeper.place()) == LinkPlace(id: id, relays: [own]) }
    await b.stopped()
  }

  @Test("link.switch: a relay is tried from outside before it is chosen at the host")
  func trial() async throws {
    let b = try await Bench()
    try b.state.change { $0.freeRelay = "https://free.example/" }
    #expect(await !b.keeper.leads(over: .free), "nothing runs that could try it")
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 && !b.run.records().all.isEmpty }
    #expect(await !b.keeper.leads(over: .own), "there is none")
    _ = try await b.orders(1)
    let free = LinkRelay(kind: .free, url: "https://free.example/")
    for answers in [true, false] {
      async let leads = b.keeper.leads(over: .free)
      let order = try #require(try await b.orders(1).first)
      let probe = try #require(order.probe)
      #expect(probe.relay == free)
      try b.say(LinkReport(probed: .init(n: probe.n + 1, answers: !answers)))
      try b.say(LinkReport(probed: .init(n: probe.n, answers: answers)))
      let said = await leads
      #expect(said == answers)
    }
    async let silent = b.keeper.leads(over: .free)
    await b.pass(LinkKeeper.trial)
    let said = await silent
    #expect(!said)
    await b.stopped()
  }

  @Test("link.killed: started again at once, and after five times in ten minutes once a minute")
  func restarts() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    for (n, pause) in [0.0, 1, 2, 4].enumerated() {
      await until { b.launcher.count == n + 1 && !b.run.records().all.isEmpty }
      b.launcher.last.end(DaemonExit(code: nil))
      guard pause > 0 else { continue }
      // Settled first: the time for an orderly end is as long as one of the pauses.
      await until { b.run.records().all.isEmpty && b.clock.waits(pause) }
      b.clock.advance(pause)
    }
    await until { b.launcher.count == 5 }
    b.launcher.last.end(DaemonExit(code: 1))
    await until { b.keeper.health == .down }
    for count in 6...7 {
      await until { b.clock.waits(LinkKeeper.rest) }
      #expect(b.launcher.count == count - 1)
      b.clock.advance(LinkKeeper.rest)
      await until { b.launcher.count == count }
      #expect(b.keeper.health == .down, "until it says that it got through")
      b.launcher.last.end(DaemonExit(code: 1))
    }
    // The first ones are long ago.
    await until { b.clock.waits(LinkKeeper.rest) }
    b.clock.advance(LinkKeeper.window)
    await until { b.launcher.count == 8 }
    #expect(b.keeper.health == .starting)
    await b.stopped()
  }

  @Test("link.silent: one that hangs is ended and started again")
  func hangs() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    for _ in 1..<LinkKeeper.looks { await b.pass(LinkReport.pace) }
    await until { b.clock.waits(LinkReport.pace) }
    // Any line will do.
    try b.say(LinkReport(state: .init(free: true), alive: true))
    await until { b.keeper.health == .on }
    for _ in 1..<LinkKeeper.looks { await b.pass(LinkReport.pace) }
    await until { b.clock.waits(LinkReport.pace) }
    #expect(b.launcher.count == 1 && b.launcher.last.signals.isEmpty)
    let first = b.launcher.last
    b.clock.advance(LinkReport.pace)
    await b.pass(LinkKeeper.orderly)
    await until { b.launcher.count == 2 }
    #expect(first.signals == [SIGTERM])
    await b.stopped()
  }

  @Test(
    "link.stuck: one that a KILL does not end holds up no end of the app, and none is started beside it",
    .timeLimit(.minutes(1)))
  func livesOn() async throws {
    let b = try await Bench(obeys: [])
    defer { for one in b.launcher.made.withLock({ $0 }) { one.end(DaemonExit(code: nil)) } }
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 && !b.run.records().all.isEmpty }
    let stuck = b.launcher.last
    let isOver = Mutex(false)
    let ending = Task {
      await b.keeper.stop()
      isOver.withLock { $0 = true }
    }
    // Its own time, and as much after each signal. No more time passes.
    for signals in [[], [SIGTERM], [SIGTERM, SIGKILL]] {
      await until { stuck.signals == signals }
      await b.pass(LinkKeeper.orderly)
    }
    await until { isOver.withLock { $0 } }
    let didEnd = isOver.withLock { $0 }
    try #require(didEnd, "the end of the app waits for it")
    await ending.value
    // Stop finds it.
    #expect(b.run.records().all.map(\.pid) == [stuck.pid])

    await b.keeper.admit(b.list)
    await until { b.keeper.health == .blocked }
    #expect(b.launcher.count == 1 && b.run.records().all.map(\.pid) == [stuck.pid])
    stuck.end(DaemonExit(code: nil))
    await until { b.run.records().all.isEmpty }
    await b.pass(LinkKeeper.pauses[1])
    await until { b.launcher.count == 2 }
    #expect(b.launcher.count == 2)
    let last = Task { await b.keeper.stop() }
    b.launcher.last.end(DaemonExit(code: nil))
    await last.value
  }

  @Test("a program that cannot be started is tried again, and that is not counted as a fall")
  func blocked() async throws {
    let b = try await Bench()
    b.memory.isOurs.withLock { $0 = false }
    await b.keeper.admit(b.list)
    for pause in [1, 2, 4, LinkKeeper.rest, LinkKeeper.rest, LinkKeeper.rest] {
      await until { b.clock.waits(pause) }
      #expect(b.keeper.health == .blocked && b.launcher.count == 0)
      b.clock.advance(pause)
    }
    await until { b.clock.waits(LinkKeeper.rest) }
    b.memory.isOurs.withLock { $0 = true }
    b.clock.advance(LinkKeeper.rest)
    await until { b.launcher.count == 1 }
    #expect(b.keeper.health == .starting)
    // It may still fall as often as any other.
    b.launcher.last.end(DaemonExit(code: 1))
    await until { b.launcher.count == 2 }
    await b.stopped()
  }

  @Test("a program that gives no answer is asked again, and no other way in is opened meanwhile")
  func noAnswer() async throws {
    let b = try await Bench(looks: false)
    b.memory.check.withLock { $0 = nil }
    let looking = Task { await b.keeper.look() }
    for pause in [1.0, 2] { await b.pass(pause) }
    await looking.value
    #expect(b.memory.checks.withLock { $0 } == 3)
    #expect(b.keeper.isBuilt && b.keeper.health == .blocked)
    #expect(throws: HelperFailure.self) { try b.keeper.place() }
    await b.keeper.admit(b.list)
    // Any other end of it says nothing of the library.
    b.memory.check.withLock { $0 = 1 }
    await b.pass(LinkKeeper.rest)
    await until { b.clock.waits(LinkKeeper.rest) }
    #expect(b.launcher.count == 0 && b.keeper.isBuilt)
    b.memory.check.withLock { $0 = LinkExit.done }
    b.clock.advance(LinkKeeper.rest)
    await until { b.launcher.count == 1 }
    await b.stopped()
  }

  @Test func aProgramThatIsNotOursIsNotEvenAsked() async throws {
    let b = try await Bench(looks: false)
    b.memory.isOurs.withLock { $0 = false }
    let looking = Task { await b.keeper.look() }
    for pause in [1.0, 2] { await b.pass(pause) }
    await looking.value
    #expect(b.memory.checks.withLock { $0 } == 0 && b.keeper.health == .blocked)
  }

  @Test("a free relay that could not be written down is not used, and is chosen again")
  func choiceIsKept() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    b.memory.breaks.withLock { $0 = true }
    let relay = LinkRelay(kind: .free, url: "https://relay.example")
    try b.say(LinkReport(chosen: relay))
    await until { b.clock.waits(LinkKeeper.rest) }
    #expect(b.state.now.freeRelay == nil)
    b.memory.breaks.withLock { $0 = false }
    b.clock.advance(LinkKeeper.rest)
    #expect(try await b.orders(2).last == LinkOrder(choose: true))
    try b.say(LinkReport(chosen: relay))
    await until { b.state.now.freeRelay == relay.url }
    await b.stopped()
  }

  @Test("link.offered_mac: a dial has one answer, and no wait outlives its time or the program")
  func dials() async throws {
    let b = try await Bench()
    let to = OfferedLink(id: b.list.devices[0], relays: [])
    #expect(try await b.keeper.dial(to) == nil, "nothing runs yet")
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    let reached = Task { try await b.keeper.dial(to) }
    #expect(try await b.orders(2).last == LinkOrder(dial: .init(n: 1, to: to)))
    // The answer to another one is none to this.
    try b.say(LinkReport(dialled: .init(n: 7, answers: false)))
    try b.say(LinkReport(dialled: .init(n: 1, answers: true)))
    // Reached, but with no relay chosen yet there is no way that it could be told.
    let failure = await #expect(throws: HelperFailure.self) { try await reached.value }
    #expect(failure?.code == .conflict)

    let slow = Task { try await b.keeper.dial(to) }
    await b.pass(LinkKeeper.dialling)
    #expect(try await slow.value == nil)

    let cut = Task { try await b.keeper.dial(to) }
    await until { b.clock.waits(LinkKeeper.dialling) }
    b.launcher.last.end(DaemonExit(code: 1))
    #expect(try await cut.value == nil)
    await until { b.launcher.count == 2 }
    await b.stopped()
  }

  @Test(
    "link.offered_mac: one that answers on the network here is told the way while the relay is out")
  func dialsWithoutRelay() async throws {
    let b = try await Bench()
    let relay = LinkRelay(kind: .free, url: "https://relay.example")
    try b.state.change { $0.freeRelay = relay.url }
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    let id = b.list.devices[0]
    try b.say(LinkReport(ready: .init(id: id), state: .init(free: false)))
    await until { b.keeper.health == .noRelay }
    #expect(throws: HelperFailure.self) { try b.keeper.place() }
    let reached = Task { try await b.keeper.dial(OfferedLink(id: id, relays: [])) }
    _ = try await b.orders(2)
    try b.say(LinkReport(dialled: .init(n: 1, answers: true)))
    #expect(try await reached.value == LinkPlace(id: id, relays: [relay]))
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

  @Test("a program that finds itself outside its sandbox is no start, and is tried again")
  func outsideItsSandbox() async throws {
    let b = try await Bench()
    await b.keeper.admit(b.list)
    await until { b.launcher.count == 1 }
    b.launcher.last.end(DaemonExit(code: LinkExit.blocked))
    await until { b.keeper.health == .blocked }
    // The daemon's port stays shut meanwhile, and no code names a way that is none.
    #expect(b.keeper.isBuilt)
    #expect(throws: HelperFailure.self) { try b.keeper.place() }
    await b.pass(LinkKeeper.pauses[1])
    await until { b.launcher.count == 2 && b.keeper.health == .starting }
    await b.stopped()
  }

  @Test func aBuildWithoutTheLibraryStartsNothingAndNamesNoPlace() async throws {
    let memory = Memory()
    memory.check.withLock { $0 = LinkExit.notBuilt }
    let b = try await Bench(memory)
    await b.keeper.admit(b.list)
    #expect(b.launcher.count == 0 && b.keeper.health == nil)
    #expect(try b.keeper.place() == nil)
  }
}
