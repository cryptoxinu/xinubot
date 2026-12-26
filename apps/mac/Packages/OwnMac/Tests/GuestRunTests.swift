import Darwin
import Foundation
import HelperTestSupport
import Testing

@testable import MacCore
@testable import OwnMac

/// A machine without a machine. It writes down what is done with it, and its helper is the test.
@MainActor final class FakeMachine: GuestMachine {
  var done: [String] = []
  var doors: [UInt32: @Sendable (Int32) -> Void] = [:]
  var canHalt = true
  /// It starts only when the test lets it.
  var isHeld = false
  var hasHelper = true
  var end: @MainActor (Bool) -> Void = { _ in }
  private var guest: Int32 = -1
  private var got = Data()

  func start() async throws {
    done.append("start")
    while isHeld { await Task.yield() }
  }
  func halt() async throws {
    guard canHalt else { throw POSIXError(.EIO) }
    done.append("halt")
  }
  func goOn() async throws { done.append("go on") }
  func listen(on port: UInt32, _ take: @escaping @Sendable (Int32) -> Void) { doors[port] = take }
  func call(port: UInt32) async -> Int32? {
    guard hasHelper, guest < 0, port == LinkPort.helper else { return nil }
    let ends = pair()
    guest = ends.guest
    return ends.host
  }

  /// What the helper has heard so far.
  var heard: [HostWord] {
    var chunk = [UInt8](repeating: 0, count: 4096)
    while guest >= 0 {
      let count = recv(guest, &chunk, chunk.count, MSG_DONTWAIT)
      guard count > 0 else { break }
      got.append(contentsOf: chunk[..<count])
    }
    return got.split(separator: 10).compactMap {
      try? JSONDecoder().decode(HostWord.self, from: Data($0))
    }
  }
  func says(_ word: GuestWord) throws {
    say(String(decoding: try JSONEncoder().encode(word), as: UTF8.self) + "\n", to: guest)
  }
}

@MainActor private final class Lab {
  let clock = TestClock()
  let machine = FakeMachine()
  let proxy: Listening
  var reports: [Report] = []
  var hasLeft = false
  var fault: (any Error)?
  var made: [[String]] = []
  private(set) var run: GuestRun!

  init() throws {
    proxy = try Listening()
    run = GuestRun(
      .init(
        // A guest may still say something when its test is over.
        make: { [weak self] set, kit, _, ended in
          guard let self else { throw CancellationError() }
          if let fault { throw fault }
          made.append([set.lastPathComponent, kit?.lastPathComponent ?? "-"])
          machine.end = ended
          return machine
        },
        clock: clock, report: { [weak self] in self?.reports.append($0) },
        leave: { [weak self] in self?.hasLeft = true }))
  }

  func start(kit: String? = "/kit.cdr") {
    run.take(
      .start(
        attempt: 5, folder: "/x", size: GuestSize(memoryMb: 4096, cpus: 2), way: proxy.path,
        proxy: ProxyCredential(username: "first", password: "p"), kit: kit))
  }

  /// The guest's word with its clock so many milliseconds off.
  func word(off: Int = 0, helper: String = HelperKit.version) -> GuestWord {
    GuestWord(
      helper: helper, os: "27.0", isSignedIn: true, hasDesktop: true, now: clock.millis() + off)
  }

  var stage: Stage? {
    if case .stage(5, let stage, _, _, _, _) = reports.last { stage } else { nil }
  }
  var isResting: Bool {
    if case .stage(5, _, _, _, let isResting, _) = reports.last { isResting } else { false }
  }
  var isOpen: Bool { machine.doors[LinkPort.relay] != nil }

  /// Asks for a page through the relay, as a program in the guest does, and gives the first lines as the proxy sees them.
  func page(_ answer: String = "HTTP/1.1 200 OK\r\n\r\n") throws -> (head: String, got: String) {
    let ends = pair()
    defer { close(ends.guest) }
    // On a line of its own: the compiler falls over a macro whose result is called at once.
    let door = try #require(machine.doors[LinkPort.relay])
    door(ends.host)
    say("CONNECT example.org:443 HTTP/1.1\r\n\r\n", to: ends.guest)
    guard let end = proxy.next(within: 300) else { return ("", everything(from: ends.guest)) }
    defer { close(end) }
    let head = proxy.head(of: end)
    say(answer, to: end)
    shutdown(end, SHUT_WR)
    return (head, everything(from: ends.guest))
  }

  /// To a guest that is ready.
  func ready() async throws {
    start()
    await eventually { self.machine.heard.contains { $0.now != nil } }
    try machine.says(word())
    await eventually { self.isOpen }
    _ = try page()
    await eventually { self.stage == .ready }
  }

  func eventually(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(1)) }
  }
  /// The clock goes on by a second whenever somebody waits for one, until it holds.
  func inTime(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled {
      clock.advance(1)
      try? await Task.sleep(for: .milliseconds(1))
    }
  }
}

private func login(_ name: String) -> String { Data("\(name):p".utf8).base64EncodedString() }

@Suite("machine.run", .timeLimit(.minutes(2))) @MainActor struct GuestRunTests {
  private let lab: Lab
  init() throws { lab = try Lab() }

  @Test func thereIsNoWayOutBeforeTheClockIsRight() async throws {
    lab.start()
    await lab.eventually { lab.machine.heard.contains { $0.now == lab.clock.millis() } }
    #expect(lab.stage == .started && !lab.isOpen)
    try lab.machine.says(lab.word(off: -60_000))
    try? await Task.sleep(for: .milliseconds(50))
    #expect(lab.stage == .started && !lab.isOpen, "its certificates would be judged by that clock")
    try lab.machine.says(lab.word(off: 300))
    await lab.eventually { lab.isOpen && lab.stage == .desktop }
    await lab.eventually { lab.machine.heard.contains(HostWord(way: true)) }
    let page = try lab.page()
    #expect(page.head.contains(login("first")))
    await lab.eventually { lab.stage == .ready }
  }

  @Test func atRestItHasNoWayOutAndAWakeBringsAnotherOne() async throws {
    try await lab.ready()
    let old = lab.machine.doors[LinkPort.relay]
    lab.run.take(.rest(attempt: 5))
    #expect(try lab.page().head == "", "closed before the processors stand still")
    await lab.eventually { lab.isResting }
    #expect(lab.machine.done == ["start", "halt"] && lab.stage == .ready)
    let stale = lab.word()
    lab.clock.advance(60)
    let credential = ProxyCredential(username: "second", password: "p")
    lab.run.take(.wake(attempt: 5, proxy: credential))
    await lab.eventually { lab.stage == .started && !lab.isResting }
    #expect(lab.machine.done == ["start", "halt", "go on"])
    // What the helper had written before the rest, with the clock of that time.
    try lab.machine.says(stale)
    try? await Task.sleep(for: .milliseconds(50))
    #expect(lab.stage == .started)
    try lab.machine.says(lab.word())
    await lab.eventually { lab.stage == .desktop }
    #expect(try lab.page().head.contains(login("second")))
    await lab.eventually { lab.stage == .ready }
    let ends = pair()
    old?(ends.host)
    #expect(everything(from: ends.guest) == "", "the way of before the rest is closed for good")
    close(ends.guest)
  }

  @Test func inTheQuietHourItIsAwakeWithoutAWayOut() async throws {
    try await lab.ready()
    lab.run.take(.rest(attempt: 5))
    await lab.eventually { lab.isResting }
    lab.run.take(.wake(attempt: 5, proxy: nil))
    await lab.eventually { !lab.isResting }
    try lab.machine.says(lab.word())
    await lab.eventually { lab.stage == .desktop }
    #expect(try lab.page().head == "")
    // Somebody needs it meanwhile: it is awake already, and only the way is missing.
    lab.run.take(.wake(attempt: 5, proxy: ProxyCredential(username: "third", password: "p")))
    await lab.eventually { lab.stage == .started }
    try lab.machine.says(lab.word())
    await lab.eventually { lab.stage == .desktop }
    #expect(try lab.page().head.contains(login("third")))
    #expect(lab.machine.done == ["start", "halt", "go on"])
  }

  @Test func aPauseHaltsItAndThenItGoesOnOnlyToShutDown() async throws {
    try await lab.ready()
    lab.run.take(.pause(attempt: 5))
    #expect(try lab.page().head == "")
    await lab.eventually { lab.machine.heard.contains(HostWord(stop: true)) }
    #expect(lab.machine.done == ["start", "halt", "go on"])
    #expect(
      lab.reports.contains { if case .stage(5, _, _, _, true, _) = $0 { true } else { false } })
    // Nothing opens the way again.
    lab.run.take(.wake(attempt: 5, proxy: ProxyCredential(username: "x", password: "p")))
    try lab.machine.says(lab.word())
    try? await Task.sleep(for: .milliseconds(50))
    #expect(try lab.page().head == "" && !lab.hasLeft)
    lab.machine.end(false)
    #expect(lab.stage == .off && lab.hasLeft)
  }

  @Test func whoeverDoesNotShutDownInAMinuteIsSwitchedOff() async throws {
    try await lab.ready()
    lab.run.take(.stop(attempt: 5))
    await lab.eventually { lab.machine.heard.contains(HostWord(stop: true)) }
    await lab.eventually { lab.clock.waits(GuestRun.shutdown) }
    lab.clock.advance(GuestRun.shutdown - 1)
    try? await Task.sleep(for: .milliseconds(20))
    #expect(!lab.hasLeft)
    lab.clock.advance(1)
    await lab.eventually { lab.hasLeft }
    #expect(lab.stage == .off)
  }

  @Test func oneThatRestsGoesOnToShutDown() async throws {
    try await lab.ready()
    lab.run.take(.rest(attempt: 5))
    // At once, while it is still being halted.
    lab.run.take(.stop(attempt: 5))
    await lab.eventually { lab.machine.heard.contains(HostWord(stop: true)) }
    #expect(lab.machine.done.last != "halt")
  }

  @Test func whatCannotBeDoneInOrderEndsIt() async throws {
    try await lab.ready()
    lab.machine.canHalt = false
    lab.run.take(.rest(attempt: 5))
    await lab.eventually { lab.hasLeft }
    #expect(lab.stage == .failed)
  }

  @Test func aPauseWhileItStartsEndsItAtOnce() async {
    lab.machine.isHeld = true
    lab.start()
    await lab.eventually { lab.machine.done == ["start"] }
    lab.run.take(.pause(attempt: 5))
    #expect(lab.hasLeft && lab.stage == .off)
    lab.machine.isHeld = false
    try? await Task.sleep(for: .milliseconds(20))
    #expect(!lab.isOpen)
  }

  @Test func oneWithoutAHelperIsNotWaitedFor() async {
    lab.machine.hasHelper = false
    lab.start()
    await lab.eventually { lab.clock.waits(GuestRun.callEvery) }
    lab.run.take(.stop(attempt: 5))
    await lab.inTime { lab.hasLeft }
  }

  @Test func anOrderForAnotherAttemptIsForNobodyHere() async throws {
    try await lab.ready()
    for order in [Order.rest(attempt: 4), .pause(attempt: 4), .stop(attempt: 6)] {
      lab.run.take(order)
    }
    lab.start()
    try? await Task.sleep(for: .milliseconds(20))
    #expect(lab.machine.done == ["start"] && lab.stage == .ready)
    #expect(try lab.page().head.contains(login("first")))
  }

  @Test func anotherHelperThanTheOneOnTheDiskIsToldOfIt() async throws {
    try await lab.ready()
    #expect(lab.made == [["live", "kit.cdr"]])
    #expect(!lab.machine.heard.contains { $0.kit != nil })
    try lab.machine.says(lab.word(helper: "0"))
    await lab.eventually { lab.machine.heard.contains(HostWord(kit: HelperKit.version)) }
    #expect(lab.stage == .ready, "it works with the one that it has")
  }

  @Test func withoutTheDiskNobodyIsToldToTakeTheHelperFromIt() async throws {
    lab.start(kit: nil)
    await lab.eventually { lab.machine.heard.contains { $0.now != nil } }
    try lab.machine.says(lab.word(helper: "0"))
    await lab.eventually { lab.machine.heard.contains(HostWord(way: true)) }
    #expect(lab.made == [["live", "-"]] && !lab.machine.heard.contains { $0.kit != nil })
  }

  @Test func aGuestThatWouldShareSomethingIsNotStarted() {
    lab.fault = ConfigurationFault.shares([.clipboard])
    lab.start()
    guard case .refused(5, [.clipboard], _) = lab.reports.first else {
      Issue.record("it was not said")
      return
    }
    #expect(lab.stage == .failed && lab.hasLeft && lab.machine.done.isEmpty)
  }
}
