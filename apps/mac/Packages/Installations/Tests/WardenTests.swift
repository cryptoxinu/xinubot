import Foundation
import Testing

@testable import Installations

private func record(peakMB: Int = 3500) -> HostedRecord {
  HostedRecord(
    generation: 1, accountUUID: UUID().uuidString, uid: 30_002, account: "xinuhosted1",
    volumeUUID: UUID().uuidString, dataRoot: "/d", releaseDir: "/r", operatorName: "Sam",
    limits: .init(diskGB: 30, peakMB: peakMB, runs: 2), nightlyHour: 4)
}
private struct Clock {
  var at = 1_800_000_000_000
  var warden = Warden()
  var record: HostedRecord? = WardenTests.make()
  var room = HostRoom(freeMB: 12_000, swappedOutMB: 100, freeDiskGB: 300)
  var memoryMB = 1700
  var cpuMs = 0
  var homeMB = 100

  /// Looks every five seconds for so long, and gives every deed with its time from the beginning.
  mutating func run(seconds: Int) -> [(Int, WardenDeed)] {
    let from = at
    var deeds: [(Int, WardenDeed)] = []
    for _ in 0..<(seconds / 5) {
      at += 5000
      deeds += warden.look(look).map { ((at - from) / 1000, $0) }
    }
    return deeds
  }
  var look: WardenLook {
    let accounts = record.map { one in
      [
        WardenLook.Account(
          record: one, signedIn: true, volumeMounted: true,
          processes: [
            .init(pid: 5, memoryMB: 0, cpuMs: 0, isOfInstallation: true, isHelper: true),
            .init(pid: 6, memoryMB: memoryMB, cpuMs: cpuMs, isOfInstallation: true),
          ], homeMB: homeMB)
      ]
    }
    return WardenLook(at: at, room: room, accounts: accounts ?? [])
  }
}
enum WardenTests { static func make() -> HostedRecord { record() } }

@Test("level.steps: amber and red after three minutes, and back only after ten calm ones")
func levels() {
  var clock = Clock()
  _ = clock.run(seconds: 60)
  #expect(clock.warden.file.level == .green)
  clock.room.freeMB = 8_500
  _ = clock.run(seconds: 175)
  #expect(clock.warden.file.level == .green)
  _ = clock.run(seconds: 15)
  #expect(clock.warden.file.level == .amber)
  clock.room.freeMB = 6_500
  _ = clock.run(seconds: 190)
  #expect(clock.warden.file.level == .red)
  clock.room.freeMB = 12_000
  _ = clock.run(seconds: 595)
  #expect(clock.warden.file.level == .red)
  _ = clock.run(seconds: 15)
  #expect(clock.warden.file.level == .green)
  // More than 200 MB to the swap in ten minutes is red at once.
  clock.room.swappedOutMB = 350
  _ = clock.run(seconds: 5)
  #expect(clock.warden.file.level == .red)
}

@Test(
  "warden.stops_account, warden.switches_off: over its budget for thirty seconds, and off after the third time"
)
func stops() {
  var clock = Clock()
  clock.memoryMB = 3600
  let first = clock.run(seconds: 40)
  #expect(first.first?.0 == 35 && first.first?.1 == .stop(generation: 1, uid: 30_002))
  // It rests: nothing of it may run for ten minutes, and then it may.
  #expect(clock.run(seconds: 60).count == 12)
  clock.memoryMB = 1000
  _ = clock.run(seconds: 600)
  #expect(clock.run(seconds: 60).isEmpty)
  for time in 2...3 {
    clock.memoryMB = 3600
    let deeds = clock.run(seconds: 45).map(\.1)
    #expect(deeds.contains(.switchOff(generation: 1)) == (time == 3))
    clock.memoryMB = 1000
    _ = clock.run(seconds: 620)
  }
}

@Test("warden.disk: a start disk under its floor stops the hosted one at once")
func disk() {
  var clock = Clock()
  _ = clock.run(seconds: 10)
  clock.room.freeDiskGB = 99
  #expect(clock.run(seconds: 5).map(\.1) == [.stop(generation: 1, uid: 30_002)])
}

@Test(
  "a guest of the operator's runs only while nobody uses the hosted one and there is room for both")
func guest() {
  var clock = Clock()
  clock.room.freeMB = 16_500
  _ = clock.run(seconds: 10)
  #expect(clock.warden.notice(clock.look).guestMayRun)
  clock.cpuMs = 3000
  _ = clock.run(seconds: 5)
  #expect(!clock.warden.notice(clock.look).guestMayRun && clock.warden.notice(clock.look).inUse)
  _ = clock.run(seconds: 605)
  #expect(clock.warden.notice(clock.look).guestMayRun)
  // One that runs has taken its part, and is not told to go for that.
  clock.room.freeMB = 15_900
  #expect(!clock.warden.notice(clock.look).guestMayRun && !clock.warden.notice(clock.look).inUse)
  clock.record = nil
  #expect(clock.warden.notice(clock.look).guestMayRun)
}

@Test("warden.leaves_others: only the account of a record, and not one that has taken its number")
func leavesOthers() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let own = host.own
  host.running[record.uid]?.append(
    .init(pid: 104, memoryMB: 4000, cpuMs: 0, isOfInstallation: true))
  var round = WardenRound(host, host.paths)
  for _ in 0..<8 {
    host.clock += 5000
    try round.step { host.clock += $0 }
  }
  // Its session, and the app that launchd brought back.
  #expect(host.running[record.uid]?.map(\.isHelper) == [false, true])
  #expect(host.running[record.uid]?.first?.pid == 100)
  #expect(host.own == own && host.touchedOwn == [])
  let reader = LevelReader(host.paths, generation: 1)
  #expect(reader.read(now: host.clock) == .green && reader.restsUntil(now: host.clock) != nil)

  // An account that was made anew with the same number is somebody else's.
  let n = try #require(host.all.firstIndex { $0.uid == record.uid })
  host.all[n].uuid = UUID().uuidString
  host.running[record.uid] = [.init(pid: 200, memoryMB: 9000, cpuMs: 0, isOfInstallation: true)]
  for _ in 0..<8 {
    host.clock += 5000
    try round.step { host.clock += $0 }
  }
  #expect(host.running[record.uid]?.count == 1)
}

@Test(
  "warden.rests_alone: what was stopped stays down, its app is not ended again, and it does not count as in use",
  arguments: [HostedRecord.Off.Why?.none, .operator, .warden])
func restsAlone(_ off: HostedRecord.Off.Why?) throws {
  let host = try FakeHost()
  defer { host.clean() }
  var record = try host.hosted()
  host.nowRoom.freeMB = 20_000
  var round = WardenRound(host, host.paths)
  func looks(_ times: Int) throws {
    for _ in 0..<times {
      host.clock += 5000
      try round.step { host.clock += $0 }
    }
  }
  let ends = { host.did.filter { $0.hasPrefix("end \(record.uid) ") }.count }
  let parts = { host.running[record.uid]?.filter(\.isOfInstallation).map(\.isHelper) }
  if let off {
    record.off = .init(at: host.clock, why: off)
    try Registry(host.paths).write(record, host)
  } else {
    host.running[record.uid]?.append(
      .init(pid: 104, memoryMB: 4000, cpuMs: 0, isOfInstallation: true))
  }
  // It is stopped, and launchd has its app back at once.
  try looks(10)
  #expect(parts() == [true])
  let before = ends()
  #expect((1...2).contains(before))
  // Nine minutes on, nobody has ended it again, and nothing of it stands in the way of the operator's own.
  for _ in 0..<90 {
    try looks(1)
    let notice = try #require(HostNotice.read(host.paths, now: host.clock))
    #expect(!notice.inUse && notice.guestMayRun)
  }
  #expect(ends() == before && parts() == [true])
  // Over its budget it comes back by itself, and otherwise not.
  try looks(30)
  #expect(parts() == (off == nil ? [true, false] : [true]))
}

@Test("notice.nobody: a word about the other one that is missing, old or damaged holds nothing up")
func noticeNobody() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let read = { HostNotice.read(host.paths, now: host.clock) }
  #expect(read() == nil)
  let busy = HostNotice(
    at: host.clock, level: .red, shortDays: [], guestMayRun: false, inUse: true)
  try RootFile.write(json(busy), to: host.paths.host, mode: 0o644)
  #expect(read() == busy)
  host.clock += HostNotice.freshMs + 1
  #expect(read() == nil)
  try RootFile.write(Data("{}".utf8), to: host.paths.host, mode: 0o644)
  #expect(read() == nil)
}

@Test("level.unreadable_is_red: no file, an old one and a damaged one")
func unreadable() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let reader = LevelReader(host.paths, generation: 1)
  #expect(reader.read(now: host.clock) == .red)
  let put = { (file: LevelFile) in
    try RootFile.write(json(file), to: host.paths.level(1), mode: 0o644)
  }
  try put(.init(level: .green, at: host.clock))
  #expect(reader.read(now: host.clock) == .green)
  #expect(reader.read(now: host.clock + 200_000) == .red)
  try RootFile.write(Data("{}".utf8), to: host.paths.level(1), mode: 0o644)
  #expect(reader.read(now: host.clock) == .red)
}

@Test("heavy.one_at_a_time, heavy.crashed_holder, heavy.waiter_goes_on")
func heavy() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let lock = HeavyLock(host.paths)
  guard case .absent = lock.take() else { throw FakeHost.Broken() }
  try RootFile.write(Data(), to: host.paths.heavyLock, mode: 0o444)
  var held: HeavyLock.Try? = lock.take()
  guard case .held = held else { throw FakeHost.Broken() }
  guard case .taken = HeavyLock(host.paths).take() else { throw FakeHost.Broken() }
  #expect(FileManager.default.contents(atPath: host.paths.heavyLock) == Data())
  held = nil
  guard case .held = lock.take() else { throw FakeHost.Broken() }
}

@Test("heavy.release: a duplicate descriptor does not keep a finished job's turn")
func heavyRelease() throws {
  let host = try FakeHost()
  defer { host.clean() }
  try RootFile.write(Data(), to: host.paths.heavyLock, mode: 0o444)
  let lock = HeavyLock(host.paths)
  func duplicateWhileHeld() throws -> Int32 {
    guard case .held(let holder) = lock.take() else { throw FakeHost.Broken() }
    return withExtendedLifetime(holder) { fcntl(holder.file, F_DUPFD_CLOEXEC, 0) }
  }
  let copy = try duplicateWhileHeld()
  try #require(copy >= 0)
  defer { close(copy) }
  guard case .held = lock.take() else {
    Issue.record("The next job must acquire the lock while the duplicate is still open")
    return
  }
}

@Test("hosted.unsupported: the helper's own no, without a look at any permission")
func profile() {
  for name in [
    "desktop.click", "apple.messages.send", "files.read", "vm.start", "system.file_find",
    "house.start", "near.look", "system.network_mark",
  ] {
    #expect(HostedProfile.refuses(name), "\(name)")
  }
  for name in ["system.health", "system.level", "vault.seal", "docs.start", "system.file_place"] {
    #expect(!HostedProfile.refuses(name), "\(name)")
  }
  #expect(HostedProfile.refuses(deviceKind: "node", hostInstalled: false, hasApprovalKey: false))
  #expect(HostedProfile.refuses(deviceKind: "mac", hostInstalled: true, hasApprovalKey: true))
  #expect(!HostedProfile.refuses(deviceKind: "phone", hostInstalled: false, hasApprovalKey: true))
}

@Test("notice.off_keeps_nothing: one that is switched off takes no room from the operator's own")
func offKeepsNothing() {
  var clock = Clock()
  clock.room.freeMB = 9_500
  _ = clock.run(seconds: 10)
  #expect(!clock.warden.notice(clock.look).guestMayRun)
  clock.record?.off = .init(at: clock.at, why: .operator)
  _ = clock.run(seconds: 5)
  #expect(clock.warden.notice(clock.look).guestMayRun)
}

@Test("notice.clock_set_back: a use that lies ahead of the clock is none")
func clockSetBack() {
  var clock = Clock()
  clock.room.freeMB = 16_500
  _ = clock.run(seconds: 10)
  clock.cpuMs = 3000
  _ = clock.run(seconds: 5)
  #expect(clock.warden.notice(clock.look).inUse)
  clock.at -= 3_600_000
  let notice = clock.warden.notice(clock.look)
  #expect(!notice.inUse && notice.guestMayRun)
  _ = clock.run(seconds: 5)
  clock.at += 3_600_000
  #expect(!clock.warden.notice(clock.look).inUse)
}
