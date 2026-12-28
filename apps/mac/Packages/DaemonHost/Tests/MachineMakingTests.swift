import Darwin
import Foundation
import HelperCore
import HelperTestSupport
import MacCore
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

extension MachineBench {
  fileprivate func report(_ report: Report) throws {
    launcher.last.far.send(try JSONEncoder().encode(report))
  }
  fileprivate func making(_ attempt: Int = 4) -> Task<MakingEnd, any Error> {
    let kept = KeptPlace(attempt: attempt, daemon: keeper.daemon ?? 0)
    return Task { [keeper] in
      try await keeper.make(space: "personal", in: kept, memoryMb: 4096, cpus: 2)
    }
  }
  /// No file and no password of it is left.
  fileprivate var isGone: Bool {
    !FileManager.default.fileExists(atPath: Disk.path(guest.root))
      && around.logins.withLock { $0.isEmpty }
  }
  /// Its program runs, and its record stands. One that has gone before that counts as a start that failed.
  fileprivate func begun(_ count: Int = 1) async {
    await until { [launcher, run] in
      guard launcher.count == count else { return false }
      let pid = launcher.last.pid
      return run.records().all.contains { $0.pid == pid }
    }
  }
}

@Suite("machine.made_at_the_mac", .timeLimit(.minutes(1))) struct MachineMakingTests {
  @Test("it is made for one space, under a record, and its password is kept here")
  func isMade() async throws {
    let b = try MachineBench(hasGuest: false)
    let making = b.making()
    await b.begun()
    let orders = try await b.orders()
    guard case .make(4, let folder, let size, let diskBytes, "/kit.cdr", let login)? = orders.first
    else {
      Issue.record("another order: \(orders)")
      return
    }
    #expect(diskBytes == 53_687_091_200, "without a volume of its own it is the least")
    #expect(folder == Disk.path(b.guest.root) && size == GuestSize(memoryMb: 4096, cpus: 2))
    #expect(b.around.logins.withLock { $0 } == ["personal": login.password])
    #expect(b.roles == ["machine"])
    let box = MachineSandbox(work: .make, folder: folder, kit: "/kit.cdr")
    #expect(b.around.boxes.withLock { $0 } == [box])
    // The daemon sees whose place it is, and that it is no start.
    let status = try await b.status()
    #expect(status.stage == .making && status.attempt == 4)
    #expect(try await b.facts().attempt == 4)
    try b.report(.making(attempt: 4, step: .download, percent: 7))
    try await eventually { await b.keeper.making?.percent == 7 }
    // One of another attempt says nothing.
    try b.report(.made(attempt: 3, os: "27.0.0"))
    _ = try makeGuest("personal", in: b.scratch.url)
    try b.report(.made(attempt: 4, os: "27.0.0"))
    await b.leaves()
    #expect(try await making.value == .made(os: "27.1"), "what stands on the disk counts")
    #expect(await b.keeper.making == nil && b.roles.isEmpty)
    #expect(await b.keeper.space == "personal")
    #expect(b.around.logins.withLock { $0.count } == 1)
    // It is in no backup.
    let vm = b.guest.root.deletingLastPathComponent()
    #expect(try vm.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    try await b.start(5)
  }

  @Test("when nothing comes of it, no file and no password stays, also when it was killed")
  func comesToNothing() async throws {
    for isKilled in [false, true] {
      let b = try MachineBench(hasGuest: false)
      let making = b.making()
      await b.begun()
      try FileManager.default.createDirectory(at: b.guest.fresh, withIntermediateDirectories: true)
      if !isKilled { try b.report(.notMade(attempt: 4, fault: .download)) }
      await b.leaves()
      #expect(try await making.value == .not(isKilled ? .closed : .download))
      #expect(b.isGone && b.roles.isEmpty)
      #expect(try await b.status().stage == .failed)
      let details = await b.keeper.details
      #expect(details.interrupted == .image)
      #expect(details.fault == (isKilled ? nil : .download))
    }
  }

  @Test("one that stands keeps its password, also when its program ended before it could say so")
  func standsWithoutAWord() async throws {
    let b = try MachineBench(hasGuest: false)
    let making = b.making()
    await b.begun()
    _ = try makeGuest("personal", in: b.scratch.url)
    b.launcher.last.end(DaemonExit(code: nil))
    #expect(try await making.value == .made(os: "27.1"))
    #expect(b.around.logins.withLock { $0["personal"] != nil } && b.guest.isMade)
  }

  @Test("one that was whole when it was killed gets its last steps, now or after the next start")
  func killedAtTheLastStep() async throws {
    func cut(_ b: MachineBench) throws {
      // Everything is made and named `.new-live`, and the folder of the copies is there.
      _ = try makeGuest("personal", in: b.scratch.url)
      try FileManager.default.moveItem(at: b.guest.live, to: b.guest.fresh)
      let copies = b.guest.folder(of: .setup).deletingLastPathComponent()
      try FileManager.default.createDirectory(at: copies, withIntermediateDirectories: true)
    }
    let b = try MachineBench(hasGuest: false)
    let making = b.making()
    await b.begun()
    try cut(b)
    await b.leaves()
    #expect(try await making.value == .made(os: "27.1"))
    #expect(b.guest.isMade && b.guest.kept == [.setup])
    #expect(b.around.logins.withLock { $0["personal"] != nil })
    // The whole Mac went down with it. The next try finds a guest that stands, and makes no second one.
    let next = try MachineBench(hasGuest: false)
    next.launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 0) }
    next.around.logins.withLock { $0 = ["personal": "kept"] }
    try cut(next)
    #expect(await code { _ = try await next.making().value } == .conflict)
    #expect(next.guest.isMade && next.guest.kept == [.setup] && next.launcher.count == 0)
    #expect(try await next.facts().guestSpace == "personal")
    #expect(next.around.logins.withLock { $0 } == ["personal": "kept"])
  }

  @Test(
    "its files stay until the process of the system has gone, and a start that fails leaves none")
  func filesGoLast() async throws {
    let b = try MachineBench(hasGuest: false)
    let making = b.making()
    await b.begun()
    b.hasMachine()
    await b.leaves()
    await until { b.clock.waits(1) }
    #expect(FileManager.default.fileExists(atPath: Disk.path(b.guest.root)))
    b.launcher.table.rows.withLock { $0[90] = nil }
    b.clock.advance(1)
    #expect(try await making.value == .not(.closed) && b.isGone)
    b.around.isOurs.withLock { $0 = false }
    #expect(await code { _ = try await b.making(5).value } == .toolFailed)
    #expect(b.launcher.count == 1 && b.isGone)
  }

  enum Comes: CaseIterable, Sendable { case stop, pause, owner, anotherDaemon }

  @Test("whatever ends it ends it also before its program has started", arguments: Comes.allCases)
  func nothingBegins(_ comes: Comes) async throws {
    let b = try MachineBench(hasGuest: false)
    // One that is started all the same ends at once, so nobody waits for it.
    b.launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 0) }
    let seen = Mutex<MakingView?>(nil)
    b.around.whileKit.withLock {
      $0 = {
        let now = await b.keeper.making
        seen.withLock { $0 = now }
        switch comes {
        case .stop: try? await b.call(.vmStop, VmStopParams(attempt: 4, force: false))
        case .pause: try? await b.call(.vmPause, VmAttempt(attempt: 4))
        case .owner: await b.keeper.stopMaking()
        case .anotherDaemon:
          await b.keeper.left()
          b.keeper.met()
        }
      }
    }
    #expect(await code { _ = try await b.making().value } == .conflict)
    #expect(seen.withLock { $0 } == MakingView(step: .image), "the page shows it")
    #expect(b.launcher.count == 0 && b.isGone)
    #expect(await b.keeper.making == nil)
    guard comes != .anotherDaemon else { return }
    let status = try await b.status()
    #expect(status.attempt == 4 && status.stage == .off)
    // The place that was kept is given back, so nothing is made in it any more.
    b.around.whileKit.withLock { $0 = nil }
    #expect(await code { _ = try await b.making().value } == .conflict)
  }

  @Test("a place that another daemon has kept is none")
  func placeOfAnotherDaemon() async throws {
    let b = try MachineBench(hasGuest: false)
    // One that is started all the same ends at once, so nobody waits for it.
    b.launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 0) }
    let kept = KeptPlace(attempt: 4, daemon: try #require(b.keeper.daemon))
    await b.keeper.left()
    b.keeper.met()
    #expect(
      await code {
        _ = try await b.keeper.make(space: "personal", in: kept, memoryMb: 4096, cpus: 2)
      } == .conflict)
    #expect(b.launcher.count == 0 && b.isGone)
  }

  @Test("what a power cut has left goes before anybody looks how much is free, in every space")
  func leftovers() async throws {
    let b = try MachineBench()
    let left = GuestFolder(
      root: b.scratch.url.appending(path: "vm/work", directoryHint: .isDirectory))
    try left.begin()
    try Data(count: 1 << 16).write(to: left.image)
    b.around.logins.withLock { $0 = ["work": "left", "personal": "kept"] }
    // While something runs nobody touches a file.
    try await b.start()
    _ = try await b.facts()
    #expect(FileManager.default.fileExists(atPath: Disk.path(left.image)))
    try b.say(.off)
    await b.leaves()
    try await b.reaches(.off)
    let facts = try await b.facts()
    #expect(!FileManager.default.fileExists(atPath: Disk.path(left.root)))
    #expect(b.around.logins.withLock { $0 } == ["personal": "kept"])
    #expect(b.guest.isMade && facts.guestSpace == "personal")
  }

  @Test("the owner, a Pause and the end of the daemon each end it")
  func ends() async throws {
    let b = try MachineBench(hasGuest: false)
    let making = b.making()
    await b.begun()
    await b.keeper.stopMaking()
    #expect(try await b.orders(2).last == .stop(attempt: 4))
    try b.report(.notMade(attempt: 4, fault: .closed))
    await b.leaves()
    #expect(try await making.value == .not(.closed))
    #expect(try await b.status().stage == .off, "the owner wanted it so")

    let second = b.making(5)
    await b.begun(2)
    let pause = Task { try await b.call(.vmPause, VmAttempt(attempt: 5)) }
    #expect(try await b.orders(2).last == .pause(attempt: 5))
    b.launcher.last.end(DaemonExit(code: 0))
    try await pause.value
    #expect(try await second.value == .not(.closed))

    let third = b.making(6)
    await b.begun(3)
    await b.keeper.left()
    b.launcher.last.end(DaemonExit(code: 0))
    #expect(try await third.value == .not(.closed))
    #expect(await code { _ = try await b.making(7).value } == .conflict, "no daemon is there")
  }

  @Test(
    "no second one, none without the disk of its helper, and none under a name with a path in it")
  func refusals() async throws {
    let b = try MachineBench()
    // One that is started all the same ends at once, so nobody waits for it.
    b.launcher.endsAtOnce.withLock { $0 = DaemonExit(code: 0) }
    #expect(await code { _ = try await b.making().value } == .conflict)
    let kept = KeptPlace(attempt: 1, daemon: 1)
    for name in ["", "..", "a/b", ".x", String(repeating: "a", count: 65)] {
      #expect(
        await code {
          _ = try await b.keeper.make(space: name, in: kept, memoryMb: 4096, cpus: 2)
        } == .invalidArgument, "\(name)")
    }
    #expect(
      await code {
        _ = try await b.keeper.make(space: "work", in: kept, memoryMb: 16384, cpus: 2)
      } == .invalidArgument)
    let empty = try MachineBench(hasGuest: false)
    empty.around.kit.withLock { $0 = nil }
    #expect(await code { _ = try await empty.making().value } == .toolFailed)
    #expect(b.launcher.count == 0 && empty.launcher.count == 0)
  }

  @Test("damage cannot authorize a replacement, even if launch would fail")
  func damagedGuest() async throws {
    let b = try MachineBench()
    try b.guest.take(.setup)
    b.around.logins.withLock { $0["personal"] = "kept" }
    try FileManager.default.removeItem(at: b.guest.live.appending(path: GuestFolder.machine))
    b.around.isOurs.withLock { $0 = false }
    #expect(await code { _ = try await b.making().value } == .conflict)
    #expect(try await b.facts().guestSpace == "personal")
    #expect(b.guest.kept == [.setup])
    #expect(await b.keeper.details.damaged)
    #expect(b.around.logins.withLock { $0["personal"] } == "kept")
    #expect(try Data(contentsOf: b.guest.live.appending(path: GuestFolder.disk)).count == 1 << 16)
    try await b.keeper.goBack()
    #expect(b.guest.isMade)
  }

  @Test("a failed preparation answers for the attempt the daemon saw")
  func secondKitFails() async throws {
    let b = try MachineBench(hasGuest: false)
    try await b.call(.vmStop, VmStopParams(attempt: 3, force: false))
    b.around.whileKit.withLock {
      $0 = {
        let seen = try? await b.status()
        #expect(seen?.stage == .making && seen?.attempt == 4)
        b.around.kit.withLock { $0 = nil }
      }
    }
    #expect(await code { _ = try await b.making().value } == .toolFailed)
    b.around.whileKit.withLock { $0 = nil }
    let end = try await b.status()
    #expect(end.attempt == 4 && end.stage == .failed)
  }

  @Test("a deletion that cannot begin leaves a warning and the password")
  func deletionBlocked() async throws {
    let b = try MachineBench()
    b.around.logins.withLock { $0["personal"] = "kept" }
    let obstacle = b.guest.root.deletingLastPathComponent().appending(path: ".deleting-personal")
    try FileManager.default.createDirectory(at: obstacle, withIntermediateDirectories: false)
    #expect(await code { try await b.keeper.delete() } == .toolFailed)
    #expect(await b.keeper.details.warning != nil)
    #expect(b.guest.isMade && b.around.logins.withLock { $0.count } == 1)
    try FileManager.default.removeItem(at: obstacle)
    try await b.keeper.delete()
    #expect(await b.keeper.details.warning == nil)
    #expect(b.isGone)
  }

  @Test("a password removal failure survives until the next sweep")
  func retryDeletion() async throws {
    let b = try MachineBench()
    _ = try await b.facts()
    b.around.logins.withLock { $0["personal"] = "kept" }
    b.around.locked.withLock { $0 = true }
    #expect(await code { try await b.keeper.delete() } == .toolFailed)
    #expect(b.around.logins.withLock { $0.count } == 1)
    #expect(await b.keeper.details.pending)
    b.around.locked.withLock { $0 = false }
    _ = try await b.facts()
    #expect(b.isGone)
    #expect(await b.keeper.details.pending == false)
  }

  @Test("set back and deleted only while it is off")
  func changes() async throws {
    let b = try MachineBench()
    try b.guest.take(.setup)
    let disk = b.guest.live.appending(path: GuestFolder.disk)
    try Data("later".utf8).write(to: disk)
    try await b.start()
    #expect(await code { try await b.keeper.goBack() } == .conflict)
    #expect(await code { try await b.keeper.delete() } == .conflict)
    b.launcher.last.end(DaemonExit(code: 0))
    try await eventually { try await b.facts().attempt == nil }
    try await b.keeper.goBack()
    #expect(try Data(contentsOf: disk).count == 1 << 16)
    b.around.logins.withLock { $0["personal"] = "kept" }
    try await b.keeper.delete()
    #expect(await b.keeper.space == nil && b.around.logins.withLock { $0.isEmpty })
    #expect(!FileManager.default.fileExists(atPath: Disk.path(b.guest.root)))
    #expect(await code { try await b.keeper.delete() } == .notFound)
  }

  @Test("Apple is asked once an hour, and only for the page")
  func image() async throws {
    let b = try MachineBench(hasGuest: false)
    #expect(try await b.facts().imageOs == nil && b.launcher.count == 0)
    let look = Task { await b.keeper.lookForImage() }
    await b.begun()
    #expect(try await b.orders() == [.look] && b.roles == ["image"])
    try b.report(.image(os: "27.0.0"))
    await b.leaves()
    await look.value
    #expect(try await b.facts().imageOs == "27.0.0" && b.roles.isEmpty)
    await b.keeper.lookForImage()
    #expect(b.launcher.count == 1)
    b.clock.advance(MachineKeeper.imageAge)
    #expect(try await b.facts().imageOs == nil)
    let again = Task { await b.keeper.lookForImage() }
    await b.begun(2)
    // It does not answer.
    await until { b.clock.waits(MachineKeeper.imagePatience) }
    b.clock.advance(MachineKeeper.imagePatience)
    b.launcher.last.end(DaemonExit(code: 0))
    await again.value
    #expect(try await b.facts().imageOs == nil && b.roles.isEmpty)
    await b.keeper.lookForImage()
    #expect(b.launcher.count == 2)
    b.clock.advance(30)
    let retry = Task { await b.keeper.lookForImage() }
    await b.begun(3)
    try b.report(.image(os: "27.1"))
    await b.leaves()
    await retry.value
    #expect(try await b.facts().imageOs == "27.1")
  }
}

@Suite("machine.kit", .timeLimit(.minutes(2))) struct GuestKitTests {
  private let scratch: Scratch
  private let vm: URL
  init() throws {
    scratch = try Scratch()
    vm = scratch.url.appending(path: "vm")
    try FileManager.default.createDirectory(at: vm, withIntermediateDirectories: true)
    try scratch.write("app/xinu-guest", "the program")
    for name in GuestKit.files { try scratch.write("app/\(name)", "script \(name)") }
  }
  private func kit(
    isOurs: Bool = true, _ commands: any CommandRunner = SystemCommands(patience: 60)
  )
    -> GuestKit
  {
    let app = scratch.url.appending(path: "app")
    return GuestKit(
      program: app.appending(path: "xinu-guest"), scripts: app, isOurs: { isOurs },
      temporary: scratch.url, commands: commands)
  }
  private var inFolder: [String] {
    get throws { try FileManager.default.contentsOfDirectory(atPath: Disk.path(vm)) }
  }

  private struct Counting: CommandRunner {
    let count: Counter
    func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
      count.value.withLock { $0 += 1 }
      return await SystemCommands(patience: 60).run(path, arguments)
    }
  }
  private final class Counter: Sendable { let value = Mutex(0) }

  @Test("a disk that macOS opens, with the installer on top and the rest in its folder")
  func isADisk() async throws {
    let count = Counter()
    let place = try #require(await kit(Counting(count: count)).disk(in: vm))
    #expect(try inFolder == [place.lastPathComponent] && place.lastPathComponent.hasPrefix("."))
    let mount = scratch.url.appending(path: "mount")
    try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
    let hdiutil = "/usr/bin/hdiutil"
    let opened = await SystemCommands(patience: 60).run(
      hdiutil,
      [
        "attach", "-nobrowse", "-readonly", "-mountpoint", Disk.path(mount), Disk.path(place),
      ])
    #expect(opened?.status == 0, "\(opened?.output ?? "no answer")")
    let installer = mount.appending(path: HelperKit.installer)
    #expect(FileManager.default.isExecutableFile(atPath: Disk.path(installer)))
    let inner = mount.appending(path: HelperKit.folder)
    #expect(
      try String(contentsOf: inner.appending(path: HelperKit.program), encoding: .utf8)
        == "the program")
    #expect(try mount.resourceValues(forKeys: [.volumeNameKey]).volumeName == HelperKit.volume)
    _ = await SystemCommands(patience: 60).run(hdiutil, ["detach", "-force", Disk.path(mount)])

    // One Xinu Host makes it once. A file of that name that it has not made itself says nothing.
    let host = kit(Counting(count: count))
    #expect(await host.disk(in: vm) == place)
    #expect(await host.disk(in: vm) == place)
    #expect(count.value.withLock { $0 } == 2)
    let another = Data("another installer".utf8)
    try another.write(to: place)
    #expect(await host.disk(in: vm) == place)
    #expect(try count.value.withLock { $0 } == 3 && Data(contentsOf: place) != another)
    // Another build takes its place.
    try scratch.write("app/xinu-guest", "a newer program")
    let newer = try #require(await kit(Counting(count: count)).disk(in: vm))
    #expect(newer != place)
    #expect(try inFolder == [newer.lastPathComponent])
  }

  @Test("nothing is taken from an app that is not ours, and a tool that fails leaves nothing")
  func refuses() async throws {
    struct Fails: CommandRunner {
      func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
        CommandResult(status: 1, output: "")
      }
    }
    #expect(await kit(isOurs: false).disk(in: vm) == nil)
    #expect(await kit(Fails()).disk(in: vm) == nil)
    #expect(try inFolder.isEmpty)
    let left = try FileManager.default.contentsOfDirectory(atPath: Disk.path(scratch.url))
    #expect(!left.contains { $0.hasPrefix("kit-") })
  }
}
