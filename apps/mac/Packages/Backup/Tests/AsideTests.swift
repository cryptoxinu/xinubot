import Foundation
import SQLite3
import Testing

@testable import Backup
@testable import HelperCore

private let one = SetName("20261224T033000Z-e7-s1200")!

private let note = "home/bots/a.md"
private let new = "home/new.md"

/// What was on this Mac before a restore: put aside whole, and back to the last byte when the restore is given up. A kill
/// at each change in between, and another one while that is mended.
@MainActor @Suite("restore-aside") struct AsideTests {
  /// All that a restore may change.
  struct Picture: Equatable {
    var files: [String: Data]
    let vault: [String: Data]
    let state: HelperState
    let place: String?
    /// The names of what is another than it was.
    func differences(from other: Picture) -> [String] {
      let names = { (a: [String: Data], b: [String: Data]) in
        Set(a.keys).union(b.keys).filter { a[$0] != b[$0] }.sorted()
      }
      return names(files, other.files) + names(vault, other.vault)
        + (state == other.state ? [] : ["state"]) + (place == other.place ? [] : ["place"])
    }
  }
  private let key = RecoveryKey.make()
  private let earlier = RecoveryKey.make()

  /// A Mac that is in use.
  private func used() throws -> Bench {
    let bench = try Bench()
    try database(bench, "INSERT INTO devices VALUES ('dev_a');")
    try bench.scratch.write("data/\(note)", "mine")
    try bench.scratch.write("data/blobs/ab/cd", "a picture")
    try bench.scratch.write("data/logs/a.log", "stays")
    try bench.scratch.write("data/restore/report.json", "of the restore before")
    try bench.service.secrets.keepBackupKey(earlier.derive())
    for name in ["daemon.identity", "connector.a", "provider.d"] {
      try bench.vault.write(name, Data("old \(name)".utf8))
    }
    try bench.state.change { state in
      state.epoch = 41
      state.switches = ["cred"]
      state.devices["dev_a"] = .init(name: "a", kind: "phone", signPub: "p")
      state.keys["key_a"] = .init(deviceId: "dev_a", pub: "p", state: .active, way: .host)
    }
    bench.place.save(try BackupPlace(bench.scratch.folder("before")))
    return bench
  }
  private func database(_ bench: Bench, _ rows: String) throws {
    var handle: OpaquePointer?
    defer { sqlite3_close_v2(handle) }
    #expect(sqlite3_open(bench.data.appending(path: "xinu.db").path, &handle) == SQLITE_OK)
    let sql = "CREATE TABLE devices (id TEXT); CREATE TABLE accounts (id TEXT); \(rows)"
    #expect(sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK)
  }
  private func picture(_ bench: Bench) throws -> Picture {
    var files: [String: Data] = [:]
    for name in bench.scratch.files("data") {
      files[name] = try Data(contentsOf: bench.data.appending(path: name))
    }
    return Picture(
      files: files, vault: bench.vault.items.withLock { $0 }, state: bench.state.now,
      place: try bench.place.load()?.folder()?.lastPathComponent)
  }
  /// What Xinu Host does before the first daemon.
  private func starts(_ bench: Bench) throws {
    try bench.service.tidyKeys()
    try aside(bench).settle()
  }
  private func isBack(_ bench: Bench, _ before: Picture, _ n: Int) throws {
    let differences = try picture(bench).differences(from: before)
    #expect(differences.isEmpty, "killed at \(n): \(differences)")
  }
  private func aside(_ bench: Bench) -> Aside {
    var aside = bench.parts.aside
    aside.gate = { [killer = bench.killer] in try killer.tick() }
    return aside
  }
  private func begin(_ bench: Bench) throws {
    try aside(bench).begin(
      one, key.derive(), BackupPlace(bench.disk), at: bench.clock.now(), replaces: true)
  }
  /// As the daemon leaves it that was stopped in the middle.
  private func isHalfPlaced(_ bench: Bench) throws {
    try bench.scratch.write("data/xinu.db", "restored")
    try bench.scratch.write("data/\(new)", "restored")
    try bench.scratch.write("data/restore/staging/db", "restored")
    guard case .underWay(var journal) = bench.parts.files.look() else {
      Issue.record("there is no journal of a restore")
      return
    }
    (journal.step, journal.error) = ("placed", "copy_damaged")
    try bench.parts.files.write(journal)
  }

  private func leaveExportScratch(_ bench: Bench) throws {
    try bench.scratch.write("data/exports/exp_ready.tar.age", "sealed export")
    try bench.scratch.write("data/exports/exp_busy-1/db.sqlite", "plain copy")
  }

  @Test func exportScratchNeverGoesAsideOrComesBack() throws {
    let bench = try used()
    let before = try picture(bench)
    try leaveExportScratch(bench)
    try begin(bench)
    #expect(!bench.scratch.files("data").contains { $0.split(separator: "/").contains("exports") })

    try isHalfPlaced(bench)
    try leaveExportScratch(bench)
    try bench.parts.aside.giveUp(at: bench.clock.now())
    #expect(try picture(bench) == before)
  }

  @Test func exportScratchAloneNeedsNoReplacement() throws {
    let bench = try Bench()
    try leaveExportScratch(bench)
    #expect(DataFolder(url: bench.data).state() == .empty)
    try aside(bench).begin(
      one, key.derive(), BackupPlace(bench.disk), at: bench.clock.now(), replaces: false)
    #expect(bench.scratch.files("data/exports").isEmpty)
    #expect(bench.scratch.files("data/restore/aside").isEmpty)
  }

  @Test func clearingExportsDoesNotFollowALink() throws {
    let bench = try used()
    let saved = try bench.scratch.write("saved/owner.tar.age", "mine")
    let link = bench.data.appending(path: "exports")
    try FileManager.default.createSymbolicLink(
      at: link, withDestinationURL: saved.deletingLastPathComponent())
    try begin(bench)
    #expect(try PathFacts(link, .data, followsLinks: false) == nil)
    #expect(try Data(contentsOf: saved) == Data("mine".utf8))
  }

  @Test func allOfItLiesAside() throws {
    let bench = try used()
    let before = try picture(bench)
    try begin(bench)
    let now = try picture(bench)
    let moved = now.files.filter { $0.key.hasPrefix("restore/aside/") }
    #expect(
      Set(moved.map { $0.key.split(separator: "/").dropFirst(3).joined(separator: "/") })
        == ["xinu.db", note, "blobs/ab/cd", "report.json"])
    #expect(
      Set(moved.values) == Set(before.files.filter { $0.key != "logs/a.log" }.values),
      "not one byte is another")
    #expect(
      Set(now.files.keys).subtracting(moved.keys)
        == ["logs/a.log", "restore/aside.copy.json", "restore/aside.json", "restore/journal.json"])
    #expect(now.place == "disk" && bench.parts.aside.before == bench.clock.now())
    #expect(bench.parts.aside.kept().isEmpty, "it is still needed")
  }

  @Test func aKillAtEachChangeOfTheBeginningLeavesTheOldMacOrTheRestore() throws {
    var (went, came) = (0, 0)
    for n in 1... {
      let bench = try used()
      let before = try picture(bench)
      bench.killer.after(n)
      try? begin(bench)
      guard bench.killer.hasKilled else { break }
      // The start after it is killed too.
      var next = try bench.restarted()
      next.killer.after(1 + n % 9)
      try? starts(next)
      next = try next.restarted()
      try starts(next)
      if next.parts.files.look() == .none {
        try isBack(next, before, n)
        #expect(!next.parts.aside.isBetween)
        came += 1
      } else {
        #expect(try next.service.secrets.backupKey() == key.derive(), "killed at \(n)")
        #expect(next.state.now.devices["dev_a"]?.revoked == true)
        #expect(next.parts.aside.before != nil)
        try next.parts.aside.giveUp(at: next.clock.now())
        try isBack(next, before, n)
        went += 1
      }
    }
    #expect(came > 15 && went > 0, "\(came) \(went)")
  }

  @Test func aKillAtEachChangeOfTheWayBackBringsItBackAllTheSame() throws {
    var (stays, came) = (0, 0)
    for n in 1... {
      let bench = try used()
      let before = try picture(bench)
      try begin(bench)
      try isHalfPlaced(bench)
      bench.killer.after(n)
      try? aside(bench).giveUp(at: bench.clock.now())
      guard bench.killer.hasKilled else {
        #expect(try picture(bench) == before)
        break
      }
      var next = try bench.restarted()
      next.killer.after(1 + n % 9)
      try? starts(next)
      next = try next.restarted()
      try starts(next)
      if next.parts.files.look() != .none {
        // The word was not written down yet, so the restore still waits.
        stays += 1
        try next.parts.aside.giveUp(at: next.clock.now())
      } else {
        came += 1
      }
      try isBack(next, before, n)
      #expect(!next.parts.aside.isBetween && next.parts.aside.kept().isEmpty)
    }
    #expect(stays > 0 && came > 15, "\(stays) \(came)")
  }

  /// Nobody knows then what of it is a restore's, so nothing is deleted.
  @Test func aJournalThatCannotBeReadIsLeftWithNothingLost() throws {
    let bench = try used()
    let before = try picture(bench)
    try begin(bench)
    try isHalfPlaced(bench)
    try leaveExportScratch(bench)
    try bench.scratch.write("data/restore/journal.json", "{")
    #expect(bench.parts.files.reasonToStay() != nil)
    try bench.parts.aside.giveUp(at: bench.clock.now())
    var after = try picture(bench)
    let left = after.files.filter { $0.key.contains("-restored/") }
    let names = Set(
      left.keys.compactMap { $0.split(separator: "/", maxSplits: 3).last.map(String.init) })
    #expect(names == ["xinu.db", new])
    for name in left.keys { after.files[name] = nil }
    #expect(after == before)
    let kept = try #require(bench.parts.aside.kept().first)
    #expect(kept.isOfRestore)
    try bench.parts.aside.delete(kept)
    #expect(try picture(bench) == before)
  }

  /// From then on there is something here that no backup has.
  @Test func onceItHasServedThereIsNoWayBack() throws {
    let bench = try used()
    try begin(bench)
    guard case .underWay(var journal) = bench.parts.files.look() else {
      Issue.record("there is no journal of a restore")
      return
    }
    journal.step = "replayed"
    try bench.parts.files.write(journal)
    #expect(throws: HelperFailure.self) { try bench.parts.aside.giveUp(at: bench.clock.now()) }
    #expect(bench.parts.files.look() == .underWay(journal))
  }

  /// It goes on the owner's word alone, and never while it is the way back.
  @Test func afterTheRestoreItStaysUntilItsOwnerSaysSo() throws {
    let bench = try used()
    try begin(bench)
    let own = try #require(
      try FileManager.default.contentsOfDirectory(
        atPath: bench.data.appending(path: "restore/aside").path
      ).first)
    try bench.parts.aside.delete(.init(name: own, at: bench.clock.now(), isOfRestore: false))
    #expect(bench.parts.aside.before != nil)
    // The daemon is done.
    try FileManager.default.removeItem(at: bench.data.appending(path: "restore/journal.json"))
    #expect(bench.parts.aside.reasonNotToStart() == nil)
    let kept = try #require(bench.parts.aside.kept().first)
    #expect(kept.at == bench.clock.now() && !kept.isOfRestore)
    try bench.parts.aside.delete(kept)
    #expect(bench.scratch.files("data/restore").isEmpty)
  }

  /// What cannot be put back keeps the daemon down: it would begin a new Xinu Bot over it.
  @Test func nothingStartsWhileThingsAreOnTheirWay() throws {
    let bench = try used()
    try begin(bench)
    try isHalfPlaced(bench)
    bench.killer.after(4)
    try? aside(bench).giveUp(at: bench.clock.now())
    let next = try bench.restarted()
    let folders = next.data.appending(path: "restore/aside").path
    chmod(folders, 0)
    #expect(next.parts.aside.reasonNotToStart() != nil && next.parts.aside.isBetween)
    chmod(folders, 0o700)
    #expect(next.parts.aside.reasonNotToStart() == nil && !next.parts.aside.isBetween)
  }

  /// BR-25: the database is gone, and what else is left goes aside with the rest.
  @Test(arguments: ["profiles/personal/a", "quarantine/a", "a folder of later/a"])
  func whatIsLeftWithoutADatabaseIsNotDeleted(left: String) throws {
    let bench = try Bench()
    try bench.scratch.write("data/\(left)", "mine")
    _ = try bench.scratch.folder("data/blobs")
    let before = try picture(bench)
    #expect(DataFolder(url: bench.data).state() == .used)
    #expect(throws: DataFolder.inUse) {
      try aside(bench).begin(
        one, key.derive(), BackupPlace(bench.disk), at: bench.clock.now(), replaces: false)
    }
    try isBack(bench, before, 0)
    try begin(bench)
    try isHalfPlaced(bench)
    try bench.scratch.write("data/\(left)", "restored")
    try bench.parts.aside.giveUp(at: bench.clock.now())
    try isBack(bench, before, 0)
  }
  /// What the devices at home and this Mac know of each other is worth nothing without its key in the Keychain, and that one
  /// stays. So does the folder, and no device has to be added again.
  @Test func theHouseStaysBesideItsKey() throws {
    let bench = try used()
    try bench.scratch.write("data/house/a.json", "the devices")
    func stays() -> Bool {
      let file = bench.data.appending(path: "house/a.json")
      return (try? Data(contentsOf: file)) == Data("the devices".utf8)
    }
    try begin(bench)
    #expect(
      try stays()
        && !picture(bench).files.keys.contains {
          $0.hasPrefix("restore/aside/") && $0.contains("/house/")
        })
    try isHalfPlaced(bench)
    try bench.parts.aside.giveUp(at: bench.clock.now())
    #expect(stays())
    for name in ["house.fabric", "house.link.lost"] {
      #expect(AtRestore(name) == .stays, "\(name)")
    }
  }
  @Test func whatMacOSKeepsOnAVolumeIsNoDataAndStays() throws {
    let its = [
      ".fseventsd/0001", ".Spotlight-V100/store", ".Trashes/501/x", ".metadata_never_index",
    ]
    let fresh = try Bench()
    for name in its { try fresh.scratch.write("data/\(name)", "of macOS") }
    #expect(DataFolder(url: fresh.data).state() == .empty)

    let bench = try used()
    for name in its { try bench.scratch.write("data/\(name)", "of macOS") }
    try begin(bench)
    let now = try picture(bench)
    #expect(its.allSatisfy { now.files[$0] == Data("of macOS".utf8) })
    #expect(!now.files.keys.contains { $0.hasPrefix("restore/aside/") && $0.contains("/.") })
  }
  @Test func emptyFoldersOfAFirstStartAreNoData() throws {
    let bench = try Bench()
    for name in ["house", "profiles", "quarantine", "workspaces", "extensions"] {
      _ = try bench.scratch.folder("data/\(name)")
    }
    try bench.scratch.write("data/.DS_Store", "x")
    #expect(DataFolder(url: bench.data).state() == .empty)
    try database(bench, "")
    #expect(DataFolder(url: bench.data).state() == .unused)
  }

  /// BR-26: on a disk of its own, which the restore has filled.
  @Test func aDiskThatTheRestoreHasFilledIsNoReasonToStay() throws {
    let bench = try Bench()
    let disk = try TestDisk(in: bench.scratch)
    defer { disk.eject() }
    let data = disk.volume.appending(path: "data", directoryHint: .isDirectory)
    let staging = data.appending(path: "restore/staging", directoryHint: .isDirectory)
    let aside = Aside(data: data, service: bench.service, memory: bench.place)
    try FileManager.default.createDirectory(
      at: data.appending(path: "home"), withIntermediateDirectories: true)
    try Data("mine".utf8).write(to: data.appending(path: "home/a.md"))
    try aside.begin(
      one, key.derive(), BackupPlace(bench.disk), at: bench.clock.now(), replaces: true)
    try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
    // At most what the small disk holds: larger pieces first, and then what is left between them.
    var written = 0
    for size in [1 << 20, 1 << 16, 1 << 12] {
      for n in 0..<64 where written < 40 << 20 {
        let piece = staging.appending(path: "\(size)-\(n)")
        guard (try? Data(count: size).write(to: piece)) != nil else { break }
        written += size
      }
    }
    #expect(throws: (any Error).self) {
      try Data(count: 1 << 20).write(to: data.appending(path: "restore/more"))
    }
    try aside.giveUp(at: bench.clock.now())
    #expect(try Data(contentsOf: data.appending(path: "home/a.md")) == Data("mine".utf8))
    #expect(RestoreFiles(data: data).look() == .none && !aside.isBetween)
  }

  /// BR-29: one damaged note is read from the other, at each step, and is whole again after the next start.
  @Test func aDamagedNoteLeavesAWayOut() throws {
    for name in ["aside.json", "aside.copy.json"] {
      let bench = try used()
      let before = try picture(bench)
      try begin(bench)
      try isHalfPlaced(bench)
      try bench.scratch.write("data/restore/\(name)", "{")
      #expect(bench.parts.aside.reasonNotToStart() == nil, "\(name)")
      #expect(bench.parts.aside.before != nil)
      let whole = try Data(contentsOf: bench.data.appending(path: "restore/aside.json"))
      #expect(whole != Data("{".utf8))
      try bench.scratch.write("data/restore/\(name)", "{")
      try bench.parts.aside.giveUp(at: bench.clock.now())
      try isBack(bench, before, 0)
    }
    // Both: nothing starts, nothing goes, and it is said where all of it lies.
    let bench = try used()
    try begin(bench)
    for name in ["aside.json", "aside.copy.json"] {
      try bench.scratch.write("data/restore/\(name)", "{")
    }
    let files = bench.scratch.files("data")
    #expect(bench.parts.aside.reasonNotToStart()?.contains("restore/aside") == true)
    #expect(bench.scratch.files("data") == files)
  }

  /// BR-34: "Stop Restoring…" failed halfway, and the restore goes on. The order does not come back from the copy later.
  @Test func anOrderThatFailedHalfwayIsForgotten() throws {
    let bench = try used()
    try begin(bench)
    try isHalfPlaced(bench)
    bench.killer.after(2)
    #expect(throws: Killer.Dead.self) { try aside(bench).giveUp(at: bench.clock.now()) }
    bench.killer.after(nil)
    let both = {
      try ["aside.json", "aside.copy.json"].map {
        try Data(contentsOf: bench.data.appending(path: "restore/\($0)"))
      }
    }
    var notes = try both()
    #expect(notes[0] != notes[1], "only the copy has the order")

    #expect(bench.parts.aside.reasonNotToStart() == nil)
    notes = try both()
    #expect(notes[0] == notes[1])
    try bench.scratch.write("data/restore/aside.json", "{")
    #expect(bench.parts.aside.reasonNotToStart() == nil)
    #expect(bench.parts.files.look() != .none, "it is still under way")
    let database = try Data(contentsOf: bench.data.appending(path: "xinu.db"))
    #expect(database == Data("restored".utf8))
  }

  /// BR-30: from the word of the owner on there is one Mac, and a damaged note of its restore takes nothing back.
  @Test func afterTheReportADamagedJournalIsNoWayBack() async throws {
    let bench = try used()
    try begin(bench)
    guard case .underWay(var journal) = bench.parts.files.look() else {
      Issue.record("there is no journal of a restore")
      return
    }
    journal.step = "replayed"
    try bench.parts.files.write(journal)
    try bench.scratch.write("data/xinu.db", "restored")
    let old = bench.scratch.files("data/restore/aside")
    try bench.scratch.write("data/restore/journal.json", "{")
    // Before that word the way back is open.
    #expect(bench.parts.aside.reasonNotToStart() == nil && bench.parts.files.look() == .damaged)
    #expect(try await bench.service.acceptRestore(epoch: 1_798_083_000))
    #expect(throws: HelperFailure.self) { try bench.parts.aside.giveUp(at: bench.clock.now()) }
    #expect(bench.parts.aside.reasonNotToStart() == nil)
    #expect(bench.parts.files.reasonToStay() == nil, "it starts again")
    let database = try Data(contentsOf: bench.data.appending(path: "xinu.db"))
    #expect(database == Data("restored".utf8))
    #expect(bench.scratch.files("data/restore/aside") == old, "what lay aside stays")
  }

  /// BR-32: nothing had been put aside wrongly, so it is not said.
  @Test func theReasonIsThatOfTheStep() throws {
    let bench = try used()
    try begin(bench)
    let notes = bench.data.appending(path: "restore").path
    try bench.scratch.write("data/restore/aside.json", "{")
    chmod(notes, 0o500)
    let why = bench.parts.aside.reasonNotToStart()
    chmod(notes, 0o700)
    #expect(why?.hasPrefix("The notes of the restore could not be brought up to date.") == true)
    #expect(bench.parts.aside.reasonNotToStart() == nil)
  }
}
