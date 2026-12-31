import Darwin
import Foundation
import HelperCore
import HelperTestSupport
import MacCore
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

/// A folder with the files of a guest, which nothing here ever runs.
func makeGuest(_ space: String, in disk: URL, os: String = "27.1") throws -> GuestFolder {
  let guest = GuestFolder(
    root: disk.appending(path: "vm/\(space)", directoryHint: .isDirectory))
  try FileManager.default.createDirectory(at: guest.live, withIntermediateDirectories: true)
  for part in [GuestFolder.disk, GuestFolder.startStorage] {
    try Data(count: 1 << 16).write(to: guest.live.appending(path: part))
  }
  try JSONEncoder().encode(MachineIdentity(model: Data(), identity: Data(), os: os))
    .write(to: guest.live.appending(path: GuestFolder.machine))
  return guest
}

/// What the keeper finds outside itself.
final class Around: Sendable {
  let isOurs = Mutex(true)
  let place: Mutex<MachinePlace>
  let softened = Mutex<[Int32]>([])
  /// So many looks for the process of the guest find none.
  let looksInVain = Mutex(0)
  let kit = Mutex<URL?>(URL(filePath: "/kit.cdr"))
  /// The password of each space that is kept.
  let locked = Mutex(false)
  let logins = Mutex<[String: String]>([:])
  /// In which sandbox each program was started.
  let boxes = Mutex<[MachineSandbox]>([])
  /// Is called while the disk with the helper is made, and right before a program starts.
  let whileKit = Mutex<(@Sendable () async -> Void)?>(nil)
  let beforeLaunch = Mutex<(@Sendable () -> Void)?>(nil)
  /// The process of the system that holds the live disk. It is there for as long as it stands in the table.
  let machine = Mutex<Int32?>(nil)
  init(_ place: MachinePlace) { self.place = Mutex(place) }
}

struct MachineBench {
  let clock = TestClock()
  let launcher = StubLauncher()
  let scratch: Scratch
  let run: RunFolder
  let guest: GuestFolder
  let around: Around
  let keeper: MachineKeeper

  init(meets: Bool = true, hasGuest: Bool = true) throws {
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    guest =
      hasGuest
      ? try makeGuest("personal", in: scratch.url)
      : GuestFolder(root: scratch.url.appending(path: "vm/personal", directoryHint: .isDirectory))
    let around = Around(MachinePlace(kind: .data, disk: scratch.url))
    self.around = around
    var parts = MachineKeeper.Parts(
      program: "/bin/x", data: scratch.url, isOurs: { around.isOurs.withLock { $0 } }, run: run,
      table: launcher.table, clock: clock,
      kit: { _ in
        await around.whileKit.withLock { $0 }?()
        return around.kit.withLock { $0 }
      },
      keepLogin: { space, password in
        if around.locked.withLock({ $0 }) { throw CancellationError() }
        around.logins.withLock { $0[space] = password }
      }, log: { _ in })
    parts.hostOS = OperatingSystemVersion(majorVersion: 27, minorVersion: 2, patchVersion: 0)
    parts.launcher = { [launcher] box in
      around.boxes.withLock { $0.append(box) }
      around.beforeLaunch.withLock { $0 }?()
      return launcher
    }
    parts.place = { around.place.withLock { $0 } }
    parts.machines = { [table = launcher.table] disk in
      guard disk.deletingLastPathComponent().lastPathComponent == "live",
        let pid = around.machine.withLock({ $0 }), table.rows.withLock({ $0[pid] != nil })
      else { return [] }
      return [pid]
    }
    parts.soften = { _, own in
      let looks = around.softened.withLock {
        $0.append(own)
        return $0.count
      }
      return looks > around.looksInVain.withLock { $0 }
    }
    keeper = MachineKeeper(parts)
    if meets { keeper.met() }
  }

  func call(_ method: HelperMethod, _ params: some Encodable & Sendable) async throws {
    _ = try await keeper.handle(method, jsonValue(params))
  }
  func start(_ attempt: Int = 1, space: String = "personal", copyFirst: Bool? = nil) async throws {
    try await call(
      .vmStart,
      VmStartParams(
        space: space, attempt: attempt, size: .init(memoryMb: 4096, cpus: 2, diskBytes: 1),
        proxy: .init(username: "machine", password: "of-this-start"), copyFirst: copyFirst))
  }
  func status() async throws -> VmStatus {
    try await fromJSON(VmStatus.self, keeper.handle(.vmStatus, .object([:])))
  }
  func facts() async throws -> VmHost {
    try await fromJSON(
      VmHost.self, keeper.handle(.vmPrecheck, jsonValue(VmSpaceParams(space: "personal"))))
  }
  func say(_ stage: Stage, attempt: Int = 1, isResting: Bool = false, _ inside: Inside? = nil)
    throws
  {
    let report = Report.stage(
      attempt: attempt, stage: stage, os: "27.1", helper: HelperKit.version, isResting: isResting,
      inside: inside)
    launcher.last.far.send(try JSONEncoder().encode(report))
  }
  func acknowledge(_ number: Int) throws {
    launcher.last.far.send(try JSONEncoder().encode(Report.completed(attempt: 1, number: number)))
  }
  /// The next orders that the program got.
  func orders(_ count: Int = 1) async throws -> [Order] {
    var orders: [Order] = []
    for await line in launcher.last.far.lines {
      orders.append(try JSONDecoder().decode(Order.self, from: line))
      if orders.count == count { break }
    }
    return orders
  }
  func reaches(_ stage: VmStatus.Stage) async throws {
    try await eventually { try await status().stage == stage }
  }
  /// The program ends once all that it said has been read, as a real one does.
  func leaves(_ code: Int32 = 0) async {
    let one = launcher.last
    one.far.closeAfterWrites(.exit)
    await until { one.channel.ended != nil }
    one.end(DaemonExit(code: code))
  }
  /// The process of the system for the guest, which only force ends.
  func hasMachine(_ pid: Int32 = 90) {
    launcher.table.rows.withLock { $0[pid] = .init(start: 1, group: pid, obeys: [SIGKILL]) }
    around.machine.withLock { $0 = pid }
  }
  var machineSignals: [Int32] {
    launcher.table.signals.withLock { $0.filter { $0.pid == 90 }.map(\.signal) }
  }
  var roles: [String] { run.records().all.map(\.role) }
}

/// When the time of the test is over it throws, so that the test has a name in the log.
func eventually(_ holds: () async throws -> Bool) async throws {
  while try await !holds() {
    try Task.checkCancellation()
    await Task.yield()
  }
}

func code(_ work: () async throws -> Void) async -> ErrorCode? {
  do { try await work() } catch { return (error as? HelperFailure)?.code }
  return nil
}

@Suite("machine.log", .timeLimit(.minutes(2))) struct MachineLogTests {
  /// As the framework writes it: the path is that of a disk, and what lies below the fault is what helps.
  private static let fault =
    #"the guest did not start: Error Domain=VZErrorDomain Code=1 "It failed." "#
    + #"UserInfo={NSFilePath=/private/a b/disk.img, NSUnderlyingError=0x1 {Error Domain=NSPOSIXErrorDomain Code=13 "No"}}"#
  private static let kept =
    #"the guest did not start: Error Domain=VZErrorDomain Code=1 "It failed." (NSPOSIXErrorDomain 13)"#

  /// The real launcher and the sandbox, with a program that writes what `xinu-vm` and the framework do.
  @Test("why a guest failed reaches the log of Xinu Host, and nothing else that its program writes")
  func reachesTheLog() async throws {
    let (scratch, lines) = (try Scratch(), Lines())
    let said = "the framework opens /private/a b/disk.img\n\(Self.fault)\nand it ends\n"
    let bytes = said.utf8.map(String.init).joined(separator: ",")
    try scratch.write(
      "vm.c",
      """
      #include <unistd.h>
      static const char said[] = {\(bytes)};
      int main(void) { return write(2, said, sizeof said) == sizeof said ? 0 : 1; }
      """)
    let program = Disk.path(scratch.url.appending(path: "vm"))
    let built = await SystemCommands(patience: 90)
      .run("/usr/bin/cc", ["-o", program, Disk.path(scratch.url.appending(path: "vm.c"))])
    try #require(built?.status == 0, "\(built?.output ?? "no answer")")
    let keeper = MachineKeeper(
      .init(
        program: program, data: scratch.url, isOurs: { true }, run: RunFolder(data: scratch.url),
        table: SystemProcesses(), clock: SystemClock(), kit: { _ in nil }, keepLogin: { _, _ in },
        log: { lines.add($0) }))
    let box = MachineSandbox(work: .run(way: Disk.path(scratch.url.appending(path: "web.sock"))))
    let process = try await keeper.launcher(in: box).launch()
    #expect(await process.ended().code == 0)
    #expect(lines.text == Self.kept + "\n")
  }

  @Test("a line that comes in pieces is one line") func pieces() {
    let lines = Lines()
    let log = MachineLog { lines.add($0) }
    for byte in Data("\(Self.fault)\n".utf8) { log.take(Data([byte])) }
    #expect(lines.text == Self.kept + "\n")
  }

  @Test("no path is kept, wherever it stands, and a slash between two words is none") func paths() {
    func words(_ text: String) -> String? { MachineLog.words(Data(text.utf8)) }
    #expect(words("the guest did not rest: “/opt/a b/c” is gone") == "the guest did not rest: “…")
    #expect(words("the guest did not rest: file:///a") == "the guest did not rest: file:…")
    #expect(words("the guest did not rest: ~/a") == "the guest did not rest: ~…")
    #expect(
      words("the guest did not wake: Input/output error")
        == "the guest did not wake: Input/output error")
    #expect(words("the guest did not wake: a\u{1B}[2Jb\r") == "the guest did not wake: a[2Jb")
    #expect(words("a note of the guest /a") == nil)
  }

  @Test("a program that writes without end gets a few short lines") func bounded() {
    let lines = Lines()
    let log = MachineLog { lines.add($0) }
    let long = Data(repeating: 97, count: MachineLog.longest)
    log.take(Data("the guest ".utf8))
    for _ in 0..<10 { log.take(long) }
    log.take(Data("\n".utf8))
    #expect(lines.text.count == MachineLog.mostWords + 1)
    for _ in 0..<100 { log.take(Data("the guest failed\n".utf8)) }
    #expect(lines.text.split(separator: "\n").count == MachineLog.mostLines)
  }
}

@Suite("machine.recorded", .timeLimit(.minutes(1))) struct MachineRecordedTests {
  @Test("it is written down before it gets its order, and forgotten when it has ended")
  func isWrittenDown() async throws {
    let b = try MachineBench()
    let before = try await b.status()
    #expect(before.attempt == nil && before.stage == .off && (before.volumeFree ?? 0) > 0)
    try await b.start()
    #expect(b.roles == ["machine"])
    let box = MachineSandbox(
      work: .run(way: Disk.path(b.run.folder.appending(path: "web.sock"))),
      folder: Disk.path(b.guest.live), kit: "/kit.cdr")
    #expect(b.around.boxes.withLock { $0 } == [box])
    let order = Order.start(
      attempt: 1, folder: Disk.path(b.guest.root), size: GuestSize(memoryMb: 4096, cpus: 2),
      way: Disk.path(b.run.folder.appending(path: "web.sock")),
      proxy: ProxyCredential(username: "machine", password: "of-this-start"), kit: "/kit.cdr")
    #expect(try await b.orders() == [order])
    await until { b.around.softened.withLock { $0 } == [b.launcher.last.pid] }
    try b.say(.off)
    await b.leaves()
    try await b.reaches(.off)
    #expect(try await b.status().attempt == 1 && b.roles.isEmpty)
  }

  @Test("the running OS follows the live set and an unsupported update stops the guest")
  func runningOS() async throws {
    let b = try MachineBench()
    try b.guest.take(.setup)
    try await b.start()
    let report = Report.stage(
      attempt: 1, stage: .hello, os: "28.0", helper: HelperKit.version, isResting: false,
      inside: nil)
    b.launcher.last.far.send(try JSONEncoder().encode(report))
    #expect(try await b.orders(2).last == .stop(attempt: 1))
    await b.leaves()
    try await b.reaches(.failed)
    #expect(try await b.facts().guestOs == "28.0")
    #expect(await code { try await b.start(2) } == .unsupported)
    try await b.keeper.goBack()
    #expect(try await b.facts().guestOs == "27.1")
  }

  @Test(
    "a guest that was made with a newer macOS than this Mac's starts, and only what updated itself does not"
  )
  func madeNewer() async throws {
    // This Mac has 27.2.0. Apple's framework let the guest be made with 27.3.1, here or on another Mac.
    let b = try MachineBench(hasGuest: false)
    _ = try makeGuest("personal", in: b.scratch.url, os: "27.3.1")
    #expect(try await b.facts().guestFits == true)
    try await b.start()
    let hello = Report.stage(
      attempt: 1, stage: .hello, os: "27.3.1", helper: HelperKit.version, isResting: false,
      inside: nil)
    b.launcher.last.far.send(try JSONEncoder().encode(hello))
    try await b.reaches(.hello)
    #expect(await b.keeper.details.warning == nil)
    let updated = Report.stage(
      attempt: 1, stage: .hello, os: "27.3.2", helper: HelperKit.version, isResting: false,
      inside: nil)
    b.launcher.last.far.send(try JSONEncoder().encode(updated))
    #expect(try await b.orders(2).last == .stop(attempt: 1))
    await b.leaves()
    try await b.reaches(.failed)
    let facts = try await b.facts()
    #expect(facts.guestOs == "27.3.2" && facts.guestFits == false)
    #expect(await code { try await b.start(2) } == .unsupported)
  }

  @Test("a guest that Apple's framework does not run on this Mac says so")
  func foreignModel() async throws {
    let b = try MachineBench()
    try await b.start()
    let refused = Report.refused(attempt: 1, shares: [], words: "not on this Mac")
    b.launcher.last.far.send(try JSONEncoder().encode(refused))
    try b.say(.failed)
    await b.leaves()
    try await b.reaches(.failed)
    #expect(await b.keeper.details.warning == "not on this Mac")
  }

  @Test("the process of the guest is looked for each second until it is found, and then no more")
  func isSoftenedOnce() async throws {
    let b = try MachineBench()
    b.around.looksInVain.withLock { $0 = 2 }
    try await b.start()
    let pid = b.launcher.last.pid
    for looks in 1...2 {
      await until { b.clock.waits(MachineKeeper.softenEvery) }
      #expect(b.around.softened.withLock { $0 } == Array(repeating: pid, count: looks))
      b.clock.advance(MachineKeeper.softenEvery)
    }
    await until { b.around.softened.withLock { $0.count } >= 3 }
    try b.say(.off)
    await b.leaves()
    try await b.reaches(.off)
    #expect(b.around.softened.withLock { $0.count } == 3)
  }

  @Test("without its record it gets no order and is ended at once")
  func withoutARecord() async throws {
    let b = try MachineBench()
    // A file stands where the records lie, so none can be written.
    try b.scratch.write("run/processes", "")
    #expect(await code { try await b.start() } == .toolFailed)
    #expect(b.launcher.last.signals == [SIGKILL])
    var count = 0
    for await _ in b.launcher.last.far.lines { count += 1 }
    #expect(count == 0, "no order went out")
    #expect(try await b.status().attempt == nil)
  }

  @Test("one start, one process, also when its answer was lost")
  func oneProcess() async throws {
    let b = try MachineBench()
    try await b.start()
    try await b.start()
    #expect(b.launcher.count == 1)
    #expect(await code { try await b.start(2) } == .conflict)
    b.launcher.last.end(DaemonExit(code: 1))
    try await b.reaches(.failed)
    // Asked once more for the one that has ended: that is no new start.
    try await b.start()
    #expect(b.launcher.count == 1)
    try await b.start(2)
    #expect(b.launcher.count == 2)
  }

  @Test("one that an earlier Xinu Host left keeps the disk until it has ended")
  func leftRunning() async throws {
    let b = try MachineBench()
    b.launcher.table.rows.withLock { $0[77] = .init(start: 1, group: 77, obeys: []) }
    try b.run.add(
      ProcessRecord(
        pid: 77, startedAt: 1, role: "machine", group: true, startedMicros: 0, boot: "boot 1"))
    #expect(try await b.facts().attempt == 0, "for the daemon one is awake")
    #expect(await code { try await b.start() } == .conflict)
    await until { b.clock.waits(MachineKeeper.shutdown) }
    b.clock.advance(MachineKeeper.shutdown)
    try await eventually {
      b.launcher.table.signals.withLock { $0.contains { $0.pid == 77 && $0.signal == SIGKILL } }
    }
    #expect(await code { try await b.start() } == .conflict)
    b.launcher.table.rows.withLock { $0[77] = nil }
    #expect(try await b.facts().attempt == nil)
    try await b.start()
    #expect(b.launcher.count == 1 && b.roles == ["machine"])
  }

  @Test("nothing starts that is not ours, has no guest, is of another space, or after a Stop")
  func refusals() async throws {
    let b = try MachineBench()
    #expect(await code { try await b.start(space: "work") } == .policyBlocked)
    b.around.place.withLock { $0 = MachinePlace(kind: .closed, disk: nil) }
    #expect(await code { try await b.start() } == .unsupported)
    let empty = b.scratch.url.appending(path: "x")
    b.around.place.withLock { $0 = MachinePlace(kind: .data, disk: empty) }
    #expect(await code { try await b.start() } == .notFound)
    b.around.place.withLock { $0 = MachinePlace(kind: .data, disk: b.scratch.url) }
    b.around.isOurs.withLock { $0 = false }
    #expect(await code { try await b.start() } == .toolFailed)
    b.around.isOurs.withLock { $0 = true }
    try b.run.markStopped()
    #expect(await code { try await b.start() } == .conflict)
    #expect(b.launcher.count == 0)
  }
}

@Suite("stop.ends_machine", .timeLimit(.minutes(1))) struct MachineEndsTests {
  @Test("what the daemon asks for goes to the program, and the answer waits for what it says")
  func orders() async throws {
    let b = try MachineBench()
    try await b.start()
    try b.say(.ready, Inside(level: .warn, swap: 5, diskFree: 6))
    try await b.reaches(.ready)
    #expect(
      try await b.status().inside == VmInside(level: .warn, swapBytes: 5, diskFreeBytes: 6))
    // What an older attempt says changes nothing.
    try b.say(.failed, attempt: 7)
    let rest = Task { try await b.call(.vmRest, VmAttempt(attempt: 1)) }
    #expect(try await b.orders(2).last == .rest(attempt: 1))
    #expect(try await b.status().resting == false)
    try b.say(.ready, isResting: true)
    try b.acknowledge(1)
    try await rest.value
    #expect(try await b.status().resting == true)
    let proxy = VmProxy(username: "machine", password: "of-this-wake")
    let wake = Task { try await b.call(.vmWake, VmWakeParams(attempt: 1, proxy: proxy)) }
    let credential = ProxyCredential(username: "machine", password: "of-this-wake")
    #expect(try await b.orders() == [.wake(attempt: 1, proxy: credential)])
    try b.say(.started)
    try b.acknowledge(2)
    try await wake.value
    #expect(try await b.status().stage == .started)
    // One that is gone cannot rest, and whoever waits for it is told.
    let last = Task { await code { try await b.call(.vmRest, VmAttempt(attempt: 1)) } }
    _ = try await b.orders()
    b.launcher.last.end(DaemonExit(code: 1))
    #expect(await last.value == .toolFailed)
    #expect(try await b.status().stage == .failed)
    #expect(await code { try await b.call(.vmRest, VmAttempt(attempt: 1)) } == .notFound)
  }

  @Test("it is off once its process has ended, and by force when that takes too long")
  func takesTooLong() async throws {
    let b = try MachineBench()
    try await b.start()
    try b.say(.ready)
    try await b.reaches(.ready)
    try await b.call(.vmStop, VmStopParams(attempt: 9, force: true))
    try await b.call(.vmStop, VmStopParams(attempt: 1, force: false))
    #expect(try await b.orders(2).last == .stop(attempt: 1))
    #expect(try await b.status().stage == .ready && b.launcher.last.signals.isEmpty)
    await until { b.clock.waits(MachineKeeper.shutdown) }
    b.clock.advance(MachineKeeper.shutdown)
    try await b.reaches(.off)
    #expect(b.launcher.last.signals == [SIGKILL] && b.roles.isEmpty)
  }

  @Test("a stop by force waits for nothing")
  func byForce() async throws {
    let b = try MachineBench()
    try await b.start()
    try await b.call(.vmStop, VmStopParams(attempt: 1, force: true))
    #expect(b.launcher.last.signals == [SIGKILL])
    try await b.reaches(.off)
  }

  @Test("Pause during resume needs its own halt, not the old resting state")
  func pauseDuringWake() async throws {
    let b = try MachineBench()
    try await b.start()
    try b.say(.ready, isResting: true)
    try await b.reaches(.ready)
    let wake = Task { await code { try await b.call(.vmWake, VmWakeParams(attempt: 1)) } }
    _ = try await b.orders(2)
    let pause = Task {
      try await b.call(.vmPause, VmAttempt(attempt: 1))
      return try await b.status().stage
    }
    #expect(try await b.orders() == [.pause(attempt: 1)])
    #expect(await b.keeper.pendingTransitions == 2)
    try b.acknowledge(1)
    _ = await wake.value
    try b.say(.started, isResting: true)
    try b.acknowledge(2)
    #expect(try await pause.value == .started)
    b.launcher.last.end(DaemonExit(code: 0))
  }

  @Test("a Pause is answered when the guest stands still, or is gone")
  func pause() async throws {
    let b = try MachineBench()
    try await b.call(.vmPause, VmAttempt(attempt: 9))
    for isGone in [false, true] {
      try await b.start(isGone ? 2 : 1)
      let attempt = isGone ? 2 : 1
      // What is true in the moment of the answer.
      let pause = Task {
        try await b.call(.vmPause, VmAttempt(attempt: attempt))
        return try await b.status().resting
      }
      #expect(try await b.orders(2).last == .pause(attempt: attempt))
      if isGone {
        b.launcher.last.end(DaemonExit(code: 0))
      } else {
        try b.say(.started, isResting: true)
        try b.acknowledge(1)
      }
      #expect(try await pause.value == (isGone ? nil : true))
      // It goes on only to shut down, and nothing wakes it any more.
      let wake = VmWakeParams(attempt: attempt)
      #expect(await code { try await b.call(.vmWake, wake) } == .notFound)
      if !isGone { b.launcher.last.end(DaemonExit(code: 0)) }
      try await b.reaches(.off)
    }
  }

  @Test("when the daemon has ended the guest is shut down, and a late start is none")
  func withTheDaemon() async throws {
    let b = try MachineBench()
    try await b.start()
    _ = try await b.orders()
    await b.keeper.left()
    // The channel is closed, which is how the program knows.
    try #require(b.launcher.last.channel.ended == .exit)
    var more = 0
    for await _ in b.launcher.last.far.lines { more += 1 }
    #expect(more == 0)
    #expect(await code { try await b.start(2) } == .conflict)
    await until { b.clock.waits(MachineKeeper.shutdown) }
    #expect(b.launcher.last.signals.isEmpty, "it has its time")
    // The end of Xinu Host does not wait that long, and the record stays for a Stop.
    let ending = Task { await b.keeper.stop() }
    await until { b.clock.waits(MachineKeeper.patience) }
    b.clock.advance(MachineKeeper.patience)
    #expect(await ending.value == false)
    #expect(b.roles == ["machine"])
    b.launcher.last.end(DaemonExit(code: 0))
    try await b.reaches(.off)
    #expect(await code { try await b.start(2) } == .conflict)
    b.keeper.met()
    try await b.start(2)
    #expect(b.launcher.count == 2)
  }

  @Test("with work in it the guest waits for the next daemon, and not for ever")
  func goesOnAlone() async throws {
    let b = try MachineBench()
    try await b.start()
    try await b.call(.vmHold, VmHoldParams(attempt: 1, seconds: 600))
    #expect(
      await code { try await b.call(.vmHold, VmHoldParams(attempt: 2, seconds: 600)) } == .notFound)
    await b.keeper.left()
    await until { b.clock.waits(600) }
    #expect(b.launcher.last.channel.ended == nil)
    // The next one is there in time and finds it, so the time of the last one means nothing.
    b.clock.advance(300)
    b.keeper.met()
    #expect(try await b.status().attempt == 1)
    b.clock.advance(300)
    try await b.call(.vmHold, VmHoldParams(attempt: 1, seconds: 600))
    #expect(b.launcher.last.channel.ended == nil)
    await b.keeper.left()
    await until { b.clock.waits(600) }
    b.clock.advance(600)
    await until { b.launcher.last.channel.ended == .exit }
    b.launcher.last.end(DaemonExit(code: 0))
    b.keeper.met()
    try await b.reaches(.off)

    // Nothing is left to do in it: it goes with the daemon, as ever.
    try await b.start(2)
    try await b.call(.vmHold, VmHoldParams(attempt: 2, seconds: 600))
    try await b.call(.vmHold, VmHoldParams(attempt: 2, seconds: 0))
    await b.keeper.left()
    #expect(b.launcher.last.channel.ended == .exit)
  }

  @Test("the end of Xinu Host ends it at once, whatever runs in it")
  func goesWithTheHost() async throws {
    let b = try MachineBench()
    try await b.start()
    try await b.call(.vmHold, VmHoldParams(attempt: 1, seconds: 600))
    let ending = Task { await b.keeper.stop() }
    await until { b.launcher.last.channel.ended == .exit }
    b.launcher.last.end(DaemonExit(code: 0))
    #expect(await ending.value)
  }

  @Test("before the code of strangers comes a copy is made, and without one nothing starts")
  func copiesFirst() async throws {
    let b = try MachineBench()
    try await b.start()
    #expect(b.guest.kept == [])
    b.launcher.last.end(DaemonExit(code: 0))
    try await b.reaches(.failed)
    let disk = b.guest.live.appending(path: GuestFolder.disk)
    try Data("before".utf8).write(to: disk)
    try await b.start(2, copyFirst: true)
    #expect(b.guest.kept == [.beforeRun])
    b.launcher.last.end(DaemonExit(code: 0))
    try await b.reaches(.failed)
    try Data("after".utf8).write(to: disk)
    try await b.keeper.goBack(to: .beforeRun)
    #expect(try Data(contentsOf: disk) == Data("before".utf8))
    #expect(await b.keeper.details.hasRunCopy)
    #expect(await b.keeper.details.runCopyDate != nil)
    #expect(
      await code { try await b.keeper.goBack() } == .toolFailed, "no copy of the set-up is there")

    let copies = b.guest.folder(of: .beforeRun).deletingLastPathComponent()
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: copies.path)
    #expect(await code { try await b.start(3, copyFirst: true) } == .toolFailed)
    #expect(b.launcher.count == 2 && b.roles.isEmpty)
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: copies.path)
  }

  @Test("before a daemon has spoken nothing starts")
  func beforeTheDaemon() async throws {
    let b = try MachineBench(meets: false)
    #expect(await code { try await b.start() } == .conflict)
    #expect(b.launcher.count == 0)
  }
}

/// Between the wish for a guest and its program lies the disk with the helper, and others are heard meanwhile.
@Suite("stop.before_it_starts", .timeLimit(.minutes(1))) struct MachineAskedTests {
  enum Comes: CaseIterable, Sendable { case stop, force, pause, end, anotherDaemon, mark }

  @Test(
    "whatever ends a guest ends also one whose program has not started", arguments: Comes.allCases)
  func nothingStarts(_ comes: Comes) async throws {
    let b = try MachineBench()
    b.around.whileKit.withLock {
      $0 = { [keeper = b.keeper, run = b.run] in
        func call(_ method: HelperMethod, _ params: some Encodable & Sendable) async {
          _ = try? await keeper.handle(method, jsonValue(params))
        }
        switch comes {
        case .stop: await call(.vmStop, VmStopParams(attempt: 1, force: false))
        case .force: await call(.vmStop, VmStopParams(attempt: 1, force: true))
        case .pause: await call(.vmPause, VmAttempt(attempt: 1))
        case .end: await keeper.left()
        case .anotherDaemon:
          await keeper.left()
          keeper.met()
        case .mark: try? run.markStopped()
        }
      }
    }
    #expect(await code { try await b.start() } == .conflict)
    #expect(b.launcher.count == 0 && b.roles.isEmpty)
    let status = try await b.status()
    #expect(status.stage == .off)
    guard [.stop, .force, .pause].contains(comes) else { return }
    #expect(status.attempt == 1, "it has its answer")
    b.around.whileKit.withLock { $0 = nil }
    // The daemon asks again for the one that it has stopped since.
    try await b.start()
    #expect(b.launcher.count == 0)
    try await b.start(2)
    #expect(b.launcher.count == 1)
  }

  @Test("meanwhile it is seen, and a second one is none")
  func isSeen() async throws {
    let b = try MachineBench()
    let seen = Mutex<[VmStatus?]>([])
    let second = Mutex<ErrorCode?>(nil)
    b.around.whileKit.withLock {
      $0 = {
        let status = try? await b.status()
        seen.withLock { $0.append(status) }
        let refused = await code { try await b.start(2) }
        second.withLock { $0 = refused }
      }
    }
    try await b.start()
    let status = try #require(seen.withLock { $0.first } ?? nil)
    #expect(status.attempt == 1 && status.stage == .started)
    #expect(second.withLock { $0 } == .conflict && b.launcher.count == 1)
  }

  @Test("one that was stopped before anybody asked for it has its answer too")
  func neverAskedFor() async throws {
    let b = try MachineBench()
    try await b.start()
    b.launcher.last.end(DaemonExit(code: 1))
    try await b.reaches(.failed)
    try await b.call(.vmStop, VmStopParams(attempt: 2, force: false))
    let status = try await b.status()
    #expect(status.attempt == 2 && status.stage == .off)
  }

  @Test("a Stop that begins while its program starts ends it before its first order")
  func markedWhileItStarts() async throws {
    let b = try MachineBench()
    b.around.beforeLaunch.withLock { $0 = { [run = b.run] in try? run.markStopped() } }
    #expect(await code { try await b.start() } == .conflict)
    #expect(b.launcher.count == 1 && b.launcher.last.signals == [SIGKILL])
    #expect(try await b.status().attempt == nil)
  }

  @Test("no size that this version does not know")
  func size() async throws {
    let b = try MachineBench()
    for (memoryMb, cpus) in [(8193, 2), (4096, 5), (0, 2), (4096, 0), (-1, 2)] {
      let params = VmStartParams(
        space: "personal", attempt: 1,
        size: .init(memoryMb: memoryMb, cpus: cpus, diskBytes: 1),
        proxy: .init(username: "a", password: "b"))
      #expect(await code { try await b.call(.vmStart, params) } == .invalidArgument)
    }
    #expect(b.launcher.count == 0)
  }
}

/// The guest itself runs in a process of the system. While that one is there the disk is open and the memory is taken.
@Suite("machine.of_the_system", .timeLimit(.minutes(1))) struct SystemMachineTests {
  @Test("it is off once the process of the system has gone too")
  func isWaitedFor() async throws {
    let b = try MachineBench()
    try await b.start()
    b.hasMachine()
    try b.say(.off)
    await b.leaves()
    for look in 1...2 {
      await until { b.clock.waits(1) }
      #expect(try await b.status().stage != .off && b.machineSignals.isEmpty)
      #expect(await code { try await b.start(2) } == .conflict)
      // It goes by itself.
      if look == 2 { b.launcher.table.rows.withLock { $0[90] = nil } }
      b.clock.advance(1)
    }
    try await b.reaches(.off)
    #expect(b.machineSignals.isEmpty && b.roles.isEmpty)
  }

  @Test("and by force when it does not go")
  func isEnded() async throws {
    let b = try MachineBench()
    try await b.start()
    b.hasMachine()
    try b.say(.off)
    await b.leaves()
    for _ in 1...MachineKeeper.machineLooks {
      await until { b.clock.waits(1) }
      #expect(b.machineSignals.isEmpty)
      b.clock.advance(1)
    }
    await until { b.machineSignals == [SIGKILL] && b.clock.waits(1) }
    b.clock.advance(1)
    try await b.reaches(.off)
  }

  @Test("a stop by force gives it no time")
  func byForce() async throws {
    let b = try MachineBench()
    try await b.start()
    b.hasMachine()
    try await b.call(.vmStop, VmStopParams(attempt: 1, force: true))
    await until { b.machineSignals == [SIGKILL] && b.clock.waits(1) }
    b.clock.advance(1)
    try await b.reaches(.off)
  }

  @Test("one that nobody can speak with any more is ended before another starts")
  func orphan() async throws {
    let b = try MachineBench()
    b.hasMachine()
    #expect(await code { try await b.start() } == .conflict)
    #expect(b.machineSignals == [SIGKILL])
    try await b.start()
    #expect(b.launcher.count == 1)
  }
}

@Suite("own_mac.place", .timeLimit(.minutes(1))) struct MachinePlaceTests {
  @Test("the facts are those of the guest and its volume")
  func facts() async throws {
    let b = try MachineBench()
    try b.guest.take(.setup)
    let facts = try await b.facts()
    #expect(facts.place == .data && facts.volume == nil && facts.guestSpace == "personal")
    #expect(facts.copies == [.setup] && facts.guestOs == "27.1" && facts.shares.isEmpty)
    #expect(facts.liveHeld > 0 && facts.startDiskFree > 0 && facts.memoryMb > 1024)
    #expect(facts.diskBytes == b.guest.diskBytes && facts.diskBytes ?? 0 > 0)
    #expect(facts.attempt == nil && facts.role == .operator)
    try await b.start()
    #expect(try await b.facts().attempt == 1)
    let refused = Report.refused(attempt: 1, shares: [.usb], words: "no")
    b.launcher.last.far.send(try JSONEncoder().encode(refused))
    try await eventually { try await b.facts().shares == [.usb] }
    b.around.place.withLock { $0 = MachinePlace(kind: .open, disk: b.scratch.url) }
    let volume = try #require(try await b.facts().volume)
    #expect(volume.used > 0 && volume.free > 0)
    #expect(volume.reserved == 0, "macOS says of each volume what it keeps for it")
  }

  @Test("a damaged guest keeps its space")
  func notWhole() throws {
    let scratch = try Scratch()
    let guest = try makeGuest("personal", in: scratch.url)
    let place = MachinePlace(kind: .data, disk: scratch.url)
    #expect(place.guest?.space == "personal")
    try FileManager.default.removeItem(at: guest.live.appending(path: GuestFolder.machine))
    #expect(place.guest?.space == "personal" && guest.state == .damaged)
    #expect(MachinePlace(kind: .closed, disk: nil).guest == nil)
  }

  @Test("beside the volume of the data, or nowhere")
  func volumes() throws {
    let scratch = try Scratch()
    let own = scratch.url.appending(path: "me/data", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
    #expect(DataRoot.machines(of: scratch.url).kind == .data)
    #expect(DataRoot.machines(of: own).kind == .data, "of other volumes")
    #expect(DataRoot.machines(of: own, volumes: scratch.url).kind == .notMade)
    let mac = scratch.url.appending(path: "me/mac", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: mac, withIntermediateDirectories: true)
    let place = DataRoot.machines(of: own, volumes: scratch.url)
    #expect(place.kind == .open && place.disk?.lastPathComponent == "mac")
  }

  @Test("the process that holds the disk gives way, and ours stays as it is")
  func softens() throws {
    let scratch = try Scratch()
    try scratch.write("disk.img", "x")
    let disk = scratch.url.appending(path: "disk.img")
    let before = getpriority(PRIO_PROCESS, 0)
    #expect(!GuestProcess.soften(disk: disk, own: 0))
    let other = Process()
    other.executableURL = URL(filePath: "/bin/sleep")
    other.arguments = ["60"]
    other.standardInput = try FileHandle(forReadingFrom: disk)
    try other.run()
    defer {
      other.terminate()
      other.waitUntilExit()
    }
    #expect(!GuestProcess.soften(disk: disk, own: other.processIdentifier))
    #expect(getpriority(PRIO_PROCESS, id_t(other.processIdentifier)) == before)
    #expect(GuestProcess.soften(disk: disk, own: 0))
    #expect(getpriority(PRIO_PROCESS, id_t(other.processIdentifier)) == GuestProcess.nice)
    #expect(getpriority(PRIO_PROCESS, 0) == before)
    // Only the program of the framework is one that may be ended.
    #expect(GuestProcess.machines(on: disk).isEmpty)
    #expect(GuestProcess.machines(on: disk, program: "sleep") == [other.processIdentifier])
  }
}
