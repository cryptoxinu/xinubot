import Darwin
import Foundation
import HelperTestSupport
import HostLine
import Testing

@testable import MacCore
@testable import OwnMac

/// A machine without a machine. It writes down what is done with it, and its helper is the test.
@MainActor final class FakeMachine: GuestMachine {
  var done: [String] = []
  var doors: [UInt32: @Sendable (Int32) -> Void] = [:]
  var canHalt = true
  var whileHalting: (@MainActor () async -> Void)?
  /// It starts only when the test lets it.
  var isHeld = false
  var hasHelper = true
  var end: @MainActor (Bool) -> Void = { _ in }
  private(set) var calls = 0
  private var guest: Int32 = -1
  private var got = Data()

  /// The helper ends, or is replaced. The next call reaches another one, which has heard nothing yet.
  func hangsUp() {
    if guest >= 0 { close(guest) }
    guest = -1
    got = Data()
  }

  var canStart = true
  func start() async throws {
    guard canStart else { throw POSIXError(.EIO) }
    done.append("start")
    while isHeld { await Task.yield() }
  }
  func halt() async throws {
    guard canHalt else { throw POSIXError(.EIO) }
    await whileHalting?()
    done.append("halt")
  }
  var whileResuming: (@MainActor () async -> Void)?
  func goOn() async throws {
    done.append("go on")
    await whileResuming?()
  }
  func listen(on port: UInt32, _ take: @escaping @Sendable (Int32) -> Void) { doors[port] = take }
  /// The helper at `LinkPort.desk`. Without it nobody listens there, and nil is silence.
  var inside: (@MainActor (InsideAsk) -> InsideSays?)?
  private(set) var desks: [LineChannel] = []
  static let value = String(repeating: "5e", count: 32)
  /// What whoever listens there shows first. Nil: nothing.
  var shows: String? = FakeMachine.value
  /// What the host wrote there, whether it was understood or not.
  private(set) var written: [String] = []
  private var requests: [(InsideAsk, LineChannel)] = []

  /// Taking and giving back the Mac also open connections. Only the request identifies its line.
  func lines(for ask: InsideAsk) -> [LineChannel] {
    requests.compactMap { $0.0 == ask ? $0.1 : nil }
  }

  /// The end of a connection to the helper of the account for work. Nil: nobody listens there.
  var work: (@MainActor () -> Int32?)?
  /// Before a connection there stands.
  var whileCalling: (@MainActor () async -> Void)?
  var hasScreen = true
  private(set) var screens: [FakeScreen] = []
  func openScreen() -> (any GuestScreen)? {
    guard hasScreen else { return nil }
    screens.append(FakeScreen())
    return screens.last
  }
  private func desk() -> Int32? {
    guard inside != nil else { return nil }
    let ends = pair()
    let line = LineChannel(descriptor: ends.guest, longest: InsideSays.longest)
    desks.append(line)
    if let shows, let hello = try? JSONEncoder().encode(InsideHello(desk: shows)) {
      line.send(hello)
    }
    Task {
      for await data in line.lines {
        written.append(String(decoding: data, as: UTF8.self))
        guard let ask = try? JSONDecoder().decode(InsideAsk.self, from: data) else { continue }
        requests.append((ask, line))
        guard let says = inside?(ask), let answer = try? JSONEncoder().encode(says)
        else { continue }
        line.send(answer)
      }
    }
    return ends.host
  }

  func call(port: UInt32) async -> Int32? {
    if port == LinkPort.desk {
      await whileCalling?()
      return desk()
    }
    if port == LinkPort.work { return work?() }
    var byte: UInt8 = 0
    // The host has ended the last one.
    _ = heard
    if recv(guest, &byte, 1, MSG_DONTWAIT | MSG_PEEK) == 0 { hangsUp() }
    guard hasHelper, guest < 0, port == LinkPort.helper else { return nil }
    let ends = pair()
    guest = ends.guest
    calls += 1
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
  func says(raw text: String) { say(text, to: guest) }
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
  var logged: [String] = []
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
        leave: { [weak self] in self?.hasLeft = true },
        log: { [weak self] in self?.logged.append($0) }))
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

  /// The captures of the pictures that went out.
  var pictures: [Int] {
    reports.compactMap { if case .picture(5, let picture) = $0 { picture.look } else { nil } }
  }
  private var lastStage: Report? {
    reports.last { if case .stage = $0 { true } else { false } }
  }
  var stage: Stage? {
    if case .stage(5, let stage, _, _, _, _) = lastStage { stage } else { nil }
  }
  var isResting: Bool {
    if case .stage(5, _, _, _, let isResting, _) = lastStage { isResting } else { false }
  }
  var isOpen: Bool { machine.doors[LinkPort.relay] != nil }

  /// Asks for a page through the relay, as a program in the guest does, and gives the first lines as the proxy sees them.
  func page(_ question: String = "CONNECT example.org:443 HTTP/1.1\r\n\r\n") throws -> (
    head: String, got: String
  ) {
    let ends = pair()
    defer { close(ends.guest) }
    // On a line of its own: the compiler falls over a macro whose result is called at once.
    let door = try #require(machine.doors[LinkPort.relay])
    door(ends.host)
    say(question, to: ends.guest)
    guard let end = proxy.next(within: 300) else { return ("", everything(from: ends.guest)) }
    defer { close(end) }
    let head = proxy.head(of: end)
    say("HTTP/1.1 200 OK\r\n\r\n", to: end)
    shutdown(end, SHUT_WR)
    return (head, everything(from: ends.guest))
  }

  /// As the helper asks, once it was told that the way is open.
  func probe() throws -> (head: String, got: String) {
    try page(String(decoding: ProbePage.request, as: UTF8.self))
  }

  /// To a guest that is ready.
  func ready() async throws {
    start()
    await eventually { self.machine.heard.contains { $0.now != nil } }
    try machine.says(word())
    await eventually { self.isOpen }
    _ = try probe()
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
    #expect(try lab.page().head.contains(login("first")))
    #expect(lab.stage == .desktop, "a page of the internet says nothing")
    #expect(try lab.probe().head.contains(login("first")))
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
    #expect(lab.reports.contains(.completed(attempt: 5, number: 1)))
    #expect(lab.reports.contains(.completed(attempt: 5, number: 2)))
    #expect(lab.machine.done == ["start", "halt", "go on"])
    // What the helper had written before the rest, with the clock of that time.
    try lab.machine.says(stale)
    try? await Task.sleep(for: .milliseconds(50))
    #expect(lab.stage == .started)
    try lab.machine.says(lab.word())
    await lab.eventually { lab.stage == .desktop }
    #expect(try lab.probe().head.contains(login("second")))
    await lab.eventually { lab.stage == .ready }
    let ends = pair()
    old?(ends.host)
    #expect(everything(from: ends.guest) == "", "the way of before the rest is closed for good")
    close(ends.guest)
  }

  /// While its processors stand still there is no view, and what was open is closed before they do.
  @Test func theViewGoesWithARestAndComesBackOnlyWhenAsked() async throws {
    try await lab.ready()
    let show = DeskAsk.show(ScreenLook(number: 1, maxEdge: 1280, fps: 10, kbps: 4000))
    lab.run.take(.desk(attempt: 5, number: 1, ask: show))
    await lab.inTime { lab.pictures == [1] }
    #expect(lab.reports.contains(.answered(attempt: 5, number: 1, answer: .done)))
    lab.run.take(.rest(attempt: 5))
    #expect(lab.machine.screens.first?.isClosed == true && lab.machine.done == ["start"])
    await lab.eventually { lab.isResting }
    lab.run.take(.desk(attempt: 5, number: 2, ask: show))
    #expect(lab.reports.last == .answered(attempt: 5, number: 2, answer: .refused(.conflict)))
    lab.run.take(.wake(attempt: 5, proxy: nil))
    await lab.eventually { !lab.isResting }
    #expect(lab.machine.screens.count == 1, "nobody has asked for it yet")
    lab.run.take(.desk(attempt: 5, number: 3, ask: show))
    await lab.inTime { lab.pictures == [1, 1] }
    // An order for another start is for nobody.
    let before = lab.reports.count
    lab.run.take(.desk(attempt: 4, number: 9, ask: .releaseAll))
    #expect(lab.reports.count == before)
  }

  /// Any program inside could listen at the port of the view. Only the helper hears the value, and says it back.
  @Test func thePortOfTheViewCountsOnlyWithTheValueThatTheHelperWasTold() async throws {
    let left = InsideSays.left(isSecret: false, hasOwnerApps: false)
    lab.machine.inside = { _ in left }
    var number = 0
    func ask() async -> DeskAnswer? {
      number += 1
      let mine = number
      lab.run.take(.desk(attempt: 5, number: mine, ask: .inside(.left)))
      func answer() -> DeskAnswer? {
        lab.reports.lazy.compactMap {
          if case .answered(5, mine, let answer) = $0 { answer } else { nil }
        }.first
      }
      await lab.eventually { answer() != nil }
      return answer()
    }
    func told() -> [String] { lab.machine.heard.compactMap(\.desk) }
    /// The helper says it, and shows it there from now on.
    func serves(_ value: String) async throws {
      lab.machine.shows = value
      var word = lab.word()
      word.desk = value
      word.inside = Inside(level: .normal, swap: number + 1, diskFree: 1)
      try lab.machine.says(word)
      try? await Task.sleep(for: .milliseconds(50))
    }

    try await lab.ready()
    let first = try #require(told().last)
    #expect(first.count == 64 && told().count == 1)
    lab.machine.shows = first
    #expect(await ask() == .refused(.unsupported), "the helper has not said that it is there")
    #expect(lab.machine.desks.isEmpty)
    try await serves(String(repeating: "0", count: 64))
    #expect(await ask() == .refused(.unsupported))
    #expect(lab.machine.desks.isEmpty, "that is not what it was told")
    try await serves(first)
    #expect(await ask() == .says(left))

    lab.run.take(.rest(attempt: 5))
    await lab.eventually { lab.isResting }
    lab.run.take(.wake(attempt: 5, proxy: nil))
    await lab.eventually { told().count == 2 }
    try await serves(first)
    #expect(await ask() == .refused(.unsupported), "it was good until the rest")
    let second = try #require(told().last)
    try await serves(second)
    #expect(await ask() == .says(left))

    lab.machine.hangsUp()
    await lab.inTime { lab.machine.calls == 2 }
    #expect(await ask() == .refused(.unsupported), "nobody has said it since")
    await lab.eventually { told().count == 1 }
    let third = try #require(told().last)
    #expect(Set([first, second, third]).count == 3)
    try await serves(third)
    #expect(await ask() == .says(left))
  }

  /// The helper of the other account shows another value, which the helper of root says of it. The owner's hands stop it.
  @Test func theWorkCountsOnlyWithItsOwnValueAndStandsStillWhileTheOwnerHasControl() async throws {
    let work = PlayedWork()
    let look = WorkAsk.look(job: jobId(1), from: 0, most: 0)
    let begin = WorkAsk.begin(jobs: [], projects: [])
    let seen = InsideSays.work(.seen(WorkSeen(state: .running)))
    let ready = InsideSays.work(.ready(isClosed: true, jobs: []))
    work.says = { $0 == .work(look) ? seen : $0 == .work(begin) ? ready : .done }
    lab.machine.work = { work.end() }
    var number = 0
    func ask(_ ask: DeskAsk) async -> DeskAnswer? {
      number += 1
      let mine = number
      lab.run.take(.desk(attempt: 5, number: mine, ask: ask))
      func answer() -> DeskAnswer? {
        lab.reports.lazy.compactMap {
          if case .answered(5, mine, let answer) = $0 { answer } else { nil }
        }.first
      }
      await lab.inTime { answer() != nil }
      return answer()
    }
    func says(_ value: String?) async throws {
      var word = lab.word()
      word.work = value
      word.inside = Inside(level: .normal, swap: number + 1, diskFree: 1)
      try lab.machine.says(word)
      try? await Task.sleep(for: .milliseconds(50))
    }
    try await lab.ready()
    let desk = try #require(lab.machine.heard.compactMap(\.desk).last)
    work.shows = WorkValue.of(desk)
    #expect(await ask(.work(look)) == .refused(.unsupported), "nobody has said that it is there")
    try await says(desk)
    #expect(await ask(.work(look)) == .refused(.unsupported), "that is the value of the desktop")
    #expect(work.asked.isEmpty)
    try await says(work.shows)
    #expect(await ask(.work(look)) == .says(seen))
    #expect(work.asked.first == .work(.freeze(false)))

    #expect(await ask(.freeze(gen: 1, isFrozen: true)) == .done)
    await lab.eventually { work.asked.contains(.work(.freeze(true))) }
    #expect(await ask(.work(begin)) == .refused(.owner))
    #expect(
      await ask(.workFile(number: 1, ask: .work(.open(project: project, name: "a"))))
        == .refused(.owner))
    #expect(await ask(.work(look)) == .says(seen), "to look goes at any time")
    #expect(await ask(.freeze(gen: 2, isFrozen: false)) == .done)
    await lab.eventually { work.asked.last == .work(.freeze(false)) }
    #expect(await ask(.work(begin)) == .says(ready))
    work.says = { $0 == .work(.freeze(true)) ? .refused(.failed) : .done }
    #expect(await ask(.freeze(gen: 3, isFrozen: true)) == .refused(.failed))
    work.says = { _ in .done }
    #expect(await ask(.freeze(gen: 4, isFrozen: true)) == .done)
    work.says = { $0 == .work(.freeze(false)) ? .refused(.failed) : .done }
    #expect(await ask(.freeze(gen: 5, isFrozen: false)) == .refused(.failed))
    #expect(await ask(.work(begin)) == .refused(.owner))
    work.says = { _ in .done }
    #expect(await ask(.freeze(gen: 6, isFrozen: false)) == .done)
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

  @Test func parentLossHasAnIndependentDeadline() async throws {
    let clock = lab.clock
    let deadline = Task.detached {
      try await GuestRun.waitForParentLoss(clock: clock) { true }
    }
    await lab.eventually { clock.waits(75) }
    clock.advance(74)
    #expect(clock.waits(75))
    clock.advance(1)
    try await deadline.value
  }

  @Test func pauseOverlappingResumeWaitsForTheSecondHalt() async throws {
    try await lab.ready()
    lab.run.take(.rest(attempt: 5))
    await lab.eventually { lab.isResting }
    let entered = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()
    lab.machine.whileResuming = {
      entered.continuation.finish()
      for await _ in release.stream {}
    }
    lab.run.take(.wake(attempt: 5, proxy: nil))
    for await _ in entered.stream {}
    lab.run.take(.pause(attempt: 5))
    lab.machine.whileHalting = { [lab] in
      #expect(!lab.reports.contains(.completed(attempt: 5, number: 3)))
    }
    release.continuation.finish()
    await lab.eventually { lab.reports.contains(.completed(attempt: 5, number: 3)) }
    #expect(Array(lab.machine.done.prefix(4)) == ["start", "halt", "go on", "halt"])
    lab.machine.whileHalting = nil
    lab.machine.end(false)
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
    #expect(lab.logged.count == 1 && lab.logged[0].hasPrefix("the guest did not rest: "))
  }

  /// The daemon hears only that it failed, so the reason has to stand somewhere else.
  @Test func whyItDidNotStartIsWrittenDown() async throws {
    lab.machine.canStart = false
    lab.start()
    await lab.eventually { lab.hasLeft }
    #expect(lab.stage == .failed)
    // As `any Error` it speaks through its NSError, and a `POSIXError` written out here would not.
    let why = "the guest did not start: Error Domain=NSPOSIXErrorDomain Code=5"
    #expect(lab.logged.count == 1 && lab.logged[0].hasPrefix(why), "\(lab.logged)")

    let other = try Lab()
    other.fault = CocoaError(.fileReadCorruptFile)
    other.start()
    #expect(other.stage == .failed && other.hasLeft)
    #expect(
      other.logged.count == 1 && other.logged[0].hasPrefix("the guest could not be put together: "))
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

  /// The one that is told so ends, and the other one calls again. Only that one is asked for the way.
  @Test func anotherHelperThanTheOneOnTheDiskIsReplacedBeforeAnythingIsReady() async throws {
    lab.start()
    await lab.eventually { lab.machine.heard.contains { $0.now != nil } }
    #expect(lab.made == [["live", "kit.cdr"]])
    try lab.machine.says(lab.word(helper: "0"))
    await lab.eventually { lab.machine.heard.contains(HostWord(kit: HelperKit.version)) }
    await lab.eventually { lab.stage == .hello }
    #expect(!lab.isOpen && !lab.machine.heard.contains { $0.way != nil })
    lab.machine.hangsUp()
    await lab.inTime { lab.machine.calls == 2 }
    try lab.machine.says(lab.word())
    await lab.eventually { lab.machine.heard.contains(HostWord(way: true)) }
    #expect(!lab.machine.heard.contains { $0.kit != nil })
    _ = try lab.probe()
    await lab.inTime { lab.stage == .ready }
  }

  @Test func withoutItsHelperItIsNotReadyAnyMoreAndTheNextOneShowsTheWayAnew() async throws {
    try await lab.ready()
    lab.machine.hangsUp()
    await lab.inTime { lab.stage == .started }
    await lab.inTime { lab.machine.calls == 2 }
    try lab.machine.says(lab.word())
    await lab.eventually { lab.machine.heard.contains(HostWord(way: true)) }
    await lab.inTime { lab.stage == .desktop }
    _ = try lab.probe()
    await lab.inTime { lab.stage == .ready }
  }

  @Test func aHelperThatHasGoneSilentIsCalledAnew() async throws {
    try await lab.ready()
    func pass(_ seconds: Double) async {
      for _ in 0..<Int(seconds / GuestRun.silenceEvery) {
        await lab.eventually { lab.clock.waits(GuestRun.silenceEvery) }
        lab.clock.advance(GuestRun.silenceEvery)
        try? await Task.sleep(for: .milliseconds(5))
      }
    }
    // It speaks each minute, so this is no silence.
    await pass(60)
    try lab.machine.says(lab.word())
    try? await Task.sleep(for: .milliseconds(20))
    await pass(60)
    #expect(lab.stage == .ready)
    // At rest it cannot speak.
    lab.run.take(.rest(attempt: 5))
    await lab.eventually { lab.isResting }
    await pass(300)
    #expect(lab.stage == .ready && lab.isResting)
    lab.run.take(.wake(attempt: 5, proxy: ProxyCredential(username: "x", password: "p")))
    await lab.eventually { !lab.isResting }
    try lab.machine.says(lab.word())
    await lab.eventually { lab.stage == .desktop }
    await pass(GuestRun.silence + 2 * GuestRun.silenceEvery)
    await lab.inTime { lab.stage == .started }
  }

  /// Xinu Host holds the Keychain and has other work than to hear a guest.
  @Test func whoeverSpeaksWithoutEndIsHeardOnceASecondAndThenSentAway() async throws {
    func waitFor(_ what: String, _ holds: () -> Bool) async throws {
      let end = ContinuousClock.now + .seconds(15)
      while !holds(), ContinuousClock.now < end {
        try Task.checkCancellation()
        await Task.yield()
      }
      try #require(holds(), "Waiting for \(what)")
    }

    lab.start()
    try await waitFor("the helper connection") { lab.machine.heard.contains { $0.now != nil } }
    let before = lab.reports.count
    // Only the last word asks for the kit. Its reply proves that the whole burst arrived before
    // we advance the guest clock, so slow delivery cannot make a word too old to accept.
    for swap in 1...50 {
      var word = lab.word(helper: swap == 50 ? "0" : HelperKit.version)
      word.inside = Inside(level: .normal, swap: swap, diskFree: 1)
      try lab.machine.says(word)
    }
    try await waitFor("the last word and the report timer") {
      lab.machine.heard.contains(HostWord(kit: HelperKit.version))
        && lab.clock.waits(GuestRun.reportEvery)
    }
    #expect(lab.reports.count == before + 1)
    lab.clock.advance(GuestRun.reportEvery)
    try await waitFor("the coalesced report and its timer") {
      guard case .stage(_, _, _, _, _, let inside)? = lab.reports.last else { return false }
      return inside?.swap == 50 && lab.clock.waits(GuestRun.reportEvery)
    }
    #expect(lab.reports.count == before + 2)
    // Let the reporting interval end. Freeze time through the flood so silence cannot close the line.
    lab.clock.advance(GuestRun.reportEvery)
    lab.machine.says(raw: String(repeating: "x\n", count: 2 * GuestRun.mostLines))
    try await waitFor("the helper to be sent away") { lab.stage == .started }
  }

  /// The wake stood in the row already when the rest came. It must not leave a way behind.
  @Test func aRestAfterAWakeClosesTheWayAgain() async throws {
    try await lab.ready()
    // Until the processors stand still, its helper may speak.
    lab.machine.whileHalting = { [lab] in
      try? lab.machine.says(lab.word())
      try? await Task.sleep(for: .milliseconds(50))
    }
    lab.run.take(.wake(attempt: 5, proxy: ProxyCredential(username: "late", password: "p")))
    lab.run.take(.rest(attempt: 5))
    await lab.eventually { lab.isResting }
    #expect(try lab.page().head == "")
  }

  @Test func withoutTheDiskNobodyIsToldToTakeTheHelperFromIt() async throws {
    lab.start(kit: nil)
    await lab.eventually { lab.machine.heard.contains { $0.now != nil } }
    try lab.machine.says(lab.word(helper: "0"))
    await lab.eventually { lab.stage == .hello || lab.isOpen }
    #expect(lab.stage == .hello && !lab.isOpen)
    try lab.machine.says(lab.word())
    await lab.eventually { lab.machine.heard.contains(HostWord(way: true)) }
    #expect(lab.made == [["live", "-"]] && !lab.machine.heard.contains { $0.kit != nil })
  }

  @Test func aGuestThatTheFrameworkDoesNotRunHereSaysSo() {
    lab.fault = ConfigurationFault.model
    lab.start()
    #expect(lab.reports.first == .refused(attempt: 5, shares: [], words: GuestRun.foreign))
    #expect(lab.stage == .failed && lab.hasLeft && lab.machine.done.isEmpty)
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
