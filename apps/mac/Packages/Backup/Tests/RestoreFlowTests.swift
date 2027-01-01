import Foundation
import SQLite3
import Testing
import XinuProtocol
import XinuSigning

@testable import Backup
@testable import HelperCore

private let newest = "20261224T033000Z-e7-s1200"
private let older = "20261223T033000Z-e7-s1100"

/// Rule 22: what must hold before the daemon starts. Rule 23: what Xinu Host does while it is down.
@MainActor @Suite("restore-flow") struct RestoreFlowTests {
  let bench: Bench
  let flow: RestoreFlow
  let key = RecoveryKey.make()

  init() throws {
    bench = try Bench()
    bench.clock.advance(1)
    flow = RestoreFlow(bench.parts)
  }

  private func ready(_ sets: [String] = [older, newest]) async throws {
    try bench.backups(key, sets)
    await flow.open(bench.disk)
    flow.key.typed = key.text
    flow.isOldHostGone = true
  }
  private var journal: RestoreJournal? {
    if case .underWay(let journal) = bench.parts.files.look() { journal } else { nil }
  }
  private var stop: RestoreFlow.Stop? {
    if case .stopped(let stop) = flow.stage { stop } else { nil }
  }
  private var isWorking: Bool {
    if case .underWay(let title, _) = flow.stage {
      title == "Bringing Xinu Bot back"
    } else {
      false
    }
  }
  /// As the daemon notes it before it ends.
  private func fails(_ error: String, step: String = "begun") throws {
    var one = try #require(journal)
    (one.error, one.step) = (error, step)
    try bench.parts.files.write(one)
    bench.control.falls(RestoreTrouble.sentence(error))
  }
  private func database(_ rows: String) throws {
    var handle: OpaquePointer?
    let path = bench.data.appending(path: "xinu.db").path
    defer { sqlite3_close_v2(handle) }
    #expect(sqlite3_open(path, &handle) == SQLITE_OK)
    let sql = "CREATE TABLE devices (id TEXT); CREATE TABLE accounts (id TEXT); \(rows)"
    #expect(sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK)
  }

  @Test func itWritesTheJournalLastAndThenStartsTheDaemon() async throws {
    for name in ["daemon.identity", "connector.a", "mcp.b", "hook.c", "provider.d", "push.apns"] {
      try bench.vault.write(name, Data("old".utf8))
    }
    try bench.state.change { state in
      state.epoch = 41
      state.devices["dev_a"] = .init(name: "a", kind: "phone", signPub: "p")
      state.keys["key_a"] = .init(deviceId: "dev_a", pub: "p", state: .active, way: .host)
    }
    try await ready()
    let files = bench.parts.files
    let seen = FakeSeen()
    bench.control.onStart.withLock { $0 = { seen.look = files.look() } }
    await flow.begin()

    #expect(flow.fault == nil)
    #expect(isWorking)
    let written = try #require(journal)
    #expect(seen.look == .underWay(written), "it was there before the start")
    #expect([written.kind, written.set, written.step] == ["restore", newest, "begun"])
    #expect(written.minEpoch == 42)
    #expect(
      bench.vault.names.filter { !$0.hasPrefix("before.") }
        == ["backup.key", "provider.d", "push.apns", "vault.recovery_pub"])
    #expect(try bench.service.secrets.backupKey() == key.derive())
    #expect(bench.state.now.devices["dev_a"]?.revoked == true)
    #expect(bench.state.now.keys["key_a"]?.state == .retired)
    #expect(bench.service.switches.isOn("backup"))
    #expect(try bench.place.load()?.folder()?.lastPathComponent == "disk")
    #expect(bench.owner.asked.withLock { $0 } == [.restore(SetName(newest)!.at)])
    let attributes = try FileManager.default.attributesOfItem(
      atPath: bench.data.appending(path: "restore/journal.json").path)
    #expect(attributes[.posixPermissions] as? Int == 0o600)
    #expect(flow.key.typed.isEmpty)
    // The paper opens the vault too, and nobody types it again.
    #expect(try bench.opening.held.withLock { $0 } == [key.vaultKey().publicKey.x963Representation])
    #expect(
      try key.derive().vaultPoint == base64url(key.vaultKey().publicKey.x963Representation))
  }

  @Test func theKeyIsInNoFile() async throws {
    try await ready()
    await flow.begin()
    let bundle = try key.derive()
    for file in bench.scratch.files() {
      let text = String(
        decoding: try Data(contentsOf: bench.scratch.root.appending(path: file)), as: UTF8.self)
      for secret in [
        key.text, key.text.replacing("-", with: ""), bundle.ageIdentity, bundle.macKey,
      ] {
        #expect(!text.contains(secret), "\(file)")
      }
    }
    for item in bench.vault.items.withLock({ $0 }).values {
      #expect(!String(decoding: item, as: UTF8.self).contains(key.groups[3] + "-"))
    }
  }

  @Test func nothingChangesWhenSomethingDoesNotHold() async throws {
    try await ready()
    let untouched = { @MainActor (why: String) in
      #expect(journal == nil, "\(why)")
      #expect(bench.vault.names.isEmpty, "\(why)")
      #expect(bench.place.load() == nil, "\(why)")
      #expect(bench.control.now.withLock { $0.isRunning }, "\(why)")
    }
    flow.isOldHostGone = false
    await flow.begin()
    untouched("the owner did not say that the old Mac is gone")

    flow.isOldHostGone = true
    flow.key.typed = RecoveryKey.make().text
    await flow.begin()
    #expect(flow.fault == "This is the key of another backup.")
    untouched("another key")

    flow.key.typed = String(key.text.dropLast()) + (key.text.last == "7" ? "8" : "7")
    await flow.begin()
    #expect(flow.fault == "A letter of the key is wrong.")
    untouched("a typing error")

    flow.key.typed = key.text
    bench.owner.agrees.withLock { $0 = false }
    await flow.begin()
    #expect(flow.fault == nil)
    untouched("the owner said no at the sheet")

    bench.owner.agrees.withLock { $0 = true }
    flow.key.typed = key.text
    bench.control.now.withLock { $0.ends = false }
    await flow.begin()
    #expect(flow.fault == "Xinu Bot could not be ended.")
    untouched("a daemon that will not end")
  }

  /// One question after the other, and a wrong key is said before the next one.
  @Test func theKeyIsAskedBeforeTheOldMac() async throws {
    try await ready()
    flow.key.typed = RecoveryKey.make().text
    flow.goOn()
    #expect(!flow.asksForOldHost && flow.fault == "This is the key of another backup.")
    flow.key.typed = key.text
    flow.goOn()
    #expect(flow.asksForOldHost && flow.fault == nil && !flow.isOldHostGone)
    #expect(journal == nil && bench.vault.names.isEmpty)
    // Nothing goes on without an answer.
    await flow.begin()
    #expect(journal == nil)
    flow.isOldHostGone = true
    await flow.begin()
    #expect(journal != nil && !flow.asksForOldHost && flow.key.typed.isEmpty)
    await flow.look()
    #expect(
      flow.stage
        == .underWay(
          title: "Bringing Xinu Bot back",
          line:
            "Reading the backup. It goes on by itself, also after a restart. Leave the disk connected."
        ))
  }

  @Test func aClockThatIsBehindIsFound() async throws {
    try await ready(["20990101T000000Z-e7-s1"])
    await flow.begin()
    #expect(flow.fault?.contains("clock") == true)
    #expect(journal == nil)
  }

  @Test func aFolderWithoutAWholeBackupIsRefused() async throws {
    let refused = { @MainActor in
      await flow.open(bench.disk)
      return flow.stage == .none ? flow.fault : nil
    }
    #expect(await refused() == "This folder holds no backup.")
    try bench.backups(key, [])
    try bench.scratch.write("disk/sets/\(newest)/db.age", "sealed")
    #expect(await refused() == "This folder holds no whole backup.")
    // BR-5: a disk that cannot be read is not called empty.
    let unreadable = sentence(PlaceFault.unreadable)
    try await bench.scratch.closed("disk/sets") { #expect(await refused() == unreadable) }
    try bench.backups(key, [newest], version: 2)
    #expect(
      await refused() == "This backup is from a newer Xinu Bot. Update Xinu Host first.")
    try bench.scratch.write("disk/format.json", "{")
    #expect(await refused() == "The first file of this backup is damaged.")
  }

  private let note = "home/bots/a.md"

  /// A new Mac has started once, before its owner said that there is a backup.
  @Test func filesThatNobodyUsedMakeRoom() async throws {
    try database("")
    try bench.scratch.write("data/\(note)", "as it comes")
    try bench.scratch.write("data/logs/a.log", "stays")
    try await ready()
    await flow.begin()
    #expect(flow.fault == nil)
    #expect(
      bench.scratch.files("data") == [
        "logs/a.log", "restore/aside.copy.json", "restore/aside.json", "restore/journal.json",
      ])
    #expect(bench.parts.aside.before == nil, "there is nothing to go back to")
  }

  /// BR-2: data in use is put aside whole, and only after its owner has read that.
  @Test func dataOfAnOwnerIsNeverOverwritten() async throws {
    try database("INSERT INTO devices VALUES ('dev_a');")
    try bench.scratch.write("data/\(note)", "mine")
    let before = bench.scratch.files("data")
    try await ready()
    #expect(!flow.replaces, "nobody could know it while the daemon ran")
    await flow.begin()
    #expect(flow.fault == nil && flow.replaces && !flow.isOldHostGone)
    guard case .choose = flow.stage else { return #expect(Bool(false)) }
    #expect(bench.scratch.files("data") == before && journal == nil)
    #expect(bench.vault.names.isEmpty)
    #expect(bench.control.now.withLock { $0.isRunning })

    flow.isOldHostGone = true
    await flow.begin()
    #expect(isWorking && journal != nil)
    let aside = bench.scratch.files("data/restore/aside")
      .map { $0.split(separator: "/").dropFirst().joined(separator: "/") }
    #expect(aside == before)
    #expect(!bench.scratch.files("data").contains(note))
    #expect(bench.owner.asked.withLock { $0.count } == 2, "each time")
  }

  /// In doubt it is somebody's: a database that cannot be read, and files without one.
  @Test func whatCannotBeReadIsInUse() throws {
    try bench.scratch.write("data/\(note)", "mine")
    try Data("no database".utf8).write(to: bench.data.appending(path: "xinu.db"))
    #expect(DataFolder(url: bench.data).state() == .used)
    try FileManager.default.removeItem(at: bench.data.appending(path: "xinu.db"))
    #expect(DataFolder(url: bench.data).state() == .used)
  }

  /// BR-2: the data is damaged and the backup lies beside it. The key is on this Mac, so no paper is needed.
  @Test func onTheSameMacTheKeyIsNotAskedFor() async throws {
    try bench.service.secrets.keepBackupKey(key.derive())
    try database("INSERT INTO devices VALUES ('dev_a');")
    try bench.backups(key, [newest])
    await flow.open(bench.disk)
    guard case .choose(let found) = flow.stage else { return #expect(Bool(false)) }
    #expect(flow.hasKey(for: found) && flow.replaces)
    flow.goOn()
    #expect(flow.asksForOldHost && flow.fault == nil)
    flow.isOldHostGone = true
    await flow.begin()
    #expect(isWorking)
    #expect(try bench.service.secrets.backupKey() == key.derive())
    #expect(bench.opening.held.withLock { $0 } == [nil], "no paper was asked for")
    // The paper of another backup is asked for.
    let other = RecoveryKey.make()
    _ = try bench.scratch.folder("other")
    try bench.backups(other, [newest], in: "other")
    #expect(
      try !flow.hasKey(for: FoundBackups(in: bench.scratch.folder("other"), data: bench.data)))
  }

  @Test func anErrorStaysOnTheScreenWithWhatToDo() async throws {
    try await ready()
    await flow.begin()
    try fails("destination_missing")
    #expect(bench.parts.files.reasonToStay() != nil, "nothing starts it again by itself")
    #expect(bench.parts.files.holdsBuild)
    await flow.look()
    await flow.lookForOlder()
    #expect(stop?.line == "The disk with the backup is not connected.")
    #expect(stop?.older == nil, "another one on the same disk would not help")
    #expect(stop?.mayMove == true && stop?.mayLeave == true)
    let starts = bench.control.now.withLock { $0.starts }
    await flow.tryAgain()
    #expect(isWorking)
    #expect(bench.control.now.withLock { $0.starts } == starts + 1)

    try fails("set_damaged")
    await flow.look()
    await flow.lookForOlder()
    #expect(stop?.older?.text == older)
    await flow.look()
    let next = try #require(stop?.older, "it stays while the disk is asked again")
    let first = try #require(journal)
    await flow.take(older: next)
    let second = try #require(journal)
    #expect([second.set, second.step] == [older, "begun"])
    #expect(second.error == nil)
    #expect(second.minEpoch == first.minEpoch)

    try fails("set_damaged")
    await flow.look()
    await flow.lookForOlder()
    #expect(stop != nil && stop?.older == nil, "there is none before it")
  }

  /// BR-6: the journal has no reason, and the daemon was given up.
  @Test func aDaemonThatWasGivenUpIsSaid() async throws {
    try await ready()
    await flow.begin()
    await flow.look()
    #expect(isWorking)
    bench.control.falls("Xinu Bot stopped at the step store.")
    await flow.look()
    #expect(stop?.line == "Xinu Bot stopped at the step store.")
    #expect(stop?.mayMove == true && stop?.mayLeave == true)
    await flow.tryAgain()
    await flow.look()
    #expect(isWorking)
  }

  /// BR-3: the first disk has died, and its owner has a copy of it.
  @Test func itGoesOnFromAnotherFolder() async throws {
    try await ready()
    await flow.begin()
    let first = try #require(journal)
    try fails("destination_missing")
    try FileManager.default.removeItem(at: bench.disk)
    await flow.look()
    let copy = try bench.scratch.folder("copy")
    try bench.backups(.make(), [newest], in: "copy")
    await flow.move(to: copy)
    #expect(flow.fault == "This is the key of another backup.")
    #expect(try bench.place.load()?.folder() == nil && journal?.error != nil)

    try bench.backups(key, [older, newest], in: "copy")
    bench.owner.agrees.withLock { $0 = false }
    await flow.move(to: copy)
    #expect(journal?.error != nil)
    bench.owner.agrees.withLock { $0 = true }
    await flow.move(to: copy)
    #expect(flow.fault == nil && isWorking)
    #expect(try bench.place.load()?.folder()?.lastPathComponent == "copy")
    let now = try #require(journal)
    #expect([now.set, now.step] == [newest, "begun"] && now.error == nil)
    #expect(now.minEpoch == first.minEpoch)
  }

  /// BR-3: the page says what comes back, and it takes the owner's hand.
  @Test func givingUpGoesBackToWhatWasHere() async throws {
    try database("INSERT INTO devices VALUES ('dev_a');")
    try bench.scratch.write("data/\(note)", "mine")
    let before = bench.scratch.files("data")
    try await ready()
    await flow.begin()
    flow.isOldHostGone = true
    await flow.begin()
    try fails("copy_damaged", step: "placed")
    try bench.scratch.write("data/xinu.db", "restored")
    await flow.look()
    let shown = try #require(stop)
    #expect(shown.before == bench.clock.now() && shown.mayLeave && !shown.mayMove)
    flow.asksToLeave = true
    bench.owner.agrees.withLock { $0 = false }
    await flow.giveUp()
    #expect(journal != nil && flow.asksToLeave)
    bench.owner.agrees.withLock { $0 = true }
    await flow.giveUp()
    #expect(flow.stage == .none && flow.fault == nil && !flow.asksToLeave)
    #expect(bench.owner.asked.withLock { $0.last } == .giveUpRestore)
    #expect(bench.opening.held.withLock { $0.count == 2 && $0[0] != nil && $0[1] == nil })
    #expect(bench.scratch.files("data") == before)
    #expect(bench.vault.names.isEmpty && bench.place.load() == nil)
    #expect(bench.control.now.withLock { $0.isRunning })
  }

  /// BR-10: the way back of an update has the same journal, no disk and nothing to give up.
  @Test func theWayBackOfAnUpdateIsNoRestoreOfABackup() async throws {
    var back = RestoreJournal(set: newest, minEpoch: 1, startedAt: 1)
    back.kind = "rollback"
    try bench.parts.files.write(back)
    await flow.look()
    #expect(
      flow.stage
        == .underWay(
          title: "Going back to the version before",
          line: "It goes on by itself, also after a restart."))
    try fails("copy_damaged")
    await flow.look()
    #expect(stop?.title == "Going back to the version before has stopped")
    #expect(stop?.mayMove == false && stop?.mayLeave == false)
    // Its owner may be far away, so it is tried again and its version is judged as ever (R-542).
    let files = bench.parts.files
    #expect(files.isUnderWay && !files.holdsBuild && files.reasonToStay() == nil)
    let journal = bench.data.appending(path: "restore/journal.json")
    try Data("{".utf8).write(to: journal)
    #expect(files.holdsBuild && files.reasonToStay() != nil)
    let update = bench.data.appending(path: "update")
    try FileManager.default.createDirectory(at: update, withIntermediateDirectories: true)
    try Data("{}".utf8).write(to: update.appending(path: "back.json"))
    #expect(!files.holdsBuild && files.reasonToStay() == nil)
    // GA-6: nor is there anything to give up when nobody can read how far it was.
    await flow.look()
    #expect(stop?.title == "Going back to the version before has stopped")
    #expect(stop?.mayLeave == false && stop?.mayMove == false)
    #expect(stop?.line.contains("restore") == false)
    try bench.scratch.write("data/xinu.db", "all of it")
    let all = bench.scratch.files("data")
    #expect(throws: HelperFailure.self) { try bench.parts.aside.giveUp(at: bench.clock.now()) }
    #expect(bench.scratch.files("data") == all)
  }

  /// Rule 23: the word is for the files that were shown, and for nothing else.
  @Test func itGoesOnWithoutTheFilesThatTheOwnerSaw() async throws {
    try await ready()
    await flow.begin()
    let (a, b) = (String(repeating: "a", count: 64), String(repeating: "b", count: 64))
    let lost = { (sha: String, more: String) in
      #"{"sha256":"\#(sha)","kind":"picture","at":1798083000000,"thread":"th_1",\#(more)}"#
    }
    try fails("set_damaged")
    await flow.look()
    #expect(stop?.files.isEmpty == true)
    try bench.scratch.write(
      "data/restore/staging/lost.json",
      "[\(lost(a, #""talk":"Holiday","name":"a.png""#)),\(lost(b, #""talk":null,"name":null"#))]")
    try fails("files_lost")
    await flow.look()
    let files = try #require(stop?.files)
    #expect(files.map(\.title) == ["a.png", "A picture"])
    #expect(files[0].line.hasPrefix("Holiday · "))
    await flow.lookForOlder()
    #expect(stop?.older?.text == older, "an older backup may have it")

    let before = try #require(journal)
    let starts = bench.control.now.withLock { $0.starts }
    // What is left out is gone, so the owner signs for it as for the restore itself.
    bench.owner.agrees.withLock { $0 = false }
    await flow.goOn(without: [files[0]])
    #expect(journal == before && bench.control.now.withLock { $0.starts } == starts)
    bench.owner.agrees.withLock { $0 = true }
    await flow.goOn(without: [files[0]])
    let day = try #require(SetName(before.set)).at
    #expect(
      bench.owner.asked.withLock { $0.suffix(2) }
        == [.restoreWithout(files: 1, day), .restoreWithout(files: 1, day)])
    let after = try #require(journal)
    #expect(after.without == [a] && after.error == nil)
    #expect([after.set, after.step] == [before.set, before.step])
    #expect(after.startedAt == before.startedAt, "it is the same restore")
    #expect(bench.control.now.withLock { $0.starts } == starts + 1)
    // Another one turned up.
    try fails("files_lost")
    await flow.goOn(without: [files[1]])
    #expect(journal?.without == [a, b])
    #expect(isWorking)
  }

  /// A backup from a newer version names it, whether it could be read or not.
  @Test func aBackupFromANewerVersionSaysWhichOne() async throws {
    try await ready()
    await flow.begin()
    try fails("schema_newer")
    await flow.look()
    #expect(stop?.line == "This backup is from a newer Xinu Bot. Update Xinu Host first.")
    var one = try #require(journal)
    one.newer = "1.10.0"
    try bench.parts.files.write(one)
    await flow.look()
    #expect(
      stop?.line
        == "This backup is from version 1.10.0 of Xinu Bot, and this Mac has an older one. Update Xinu Host first."
    )
    #expect(bench.parts.files.reasonToStay() == stop?.line)

    let said = try JSONDecoder().decode(
      RestoreStatus.self, from: Data(Self.report(newer: "1.10.0").utf8))
    let report = try #require(said.report)
    #expect(report.lines.contains { $0.text.hasPrefix("This backup is from version 1.10.0") })
    let usual = try JSONDecoder().decode(RestoreStatus.self, from: Data(Self.report().utf8))
    #expect(usual.report?.lines.contains { $0.text.contains("version") } == false)
  }

  /// BR-5: the disk would not give them just now. The page says so, and never that they are damaged.
  @Test func filesThatCannotBeReadAreNotCalledDamaged() async throws {
    try await ready()
    await flow.begin()
    // What the daemon writes: its own test compares the two.
    try bench.scratch.write(
      "data/restore/staging/lost.json",
      String(decoding: repoFile("daemon/test/helper/lost-files.json"), as: UTF8.self))
    try fails("files_unread")
    await flow.look()
    #expect(stop?.files.map(\.unread) == [true, nil])
    #expect(stop?.line == "Some files in this backup cannot be read right now.")
    for reason in ["destination_unreadable", "destination_silent", "files_unread"] {
      #expect(!RestoreTrouble.sentence(reason).contains("damaged"))
    }
    // The owner may still go on without them.
    await flow.goOn(without: try #require(stop?.files))
    #expect(journal?.without?.count == 2 && journal?.error == nil)
  }

  @Test func onceFilesAreInTheirPlaceNoOtherSetIsTaken() async throws {
    try await ready()
    await flow.begin()
    for step in ["placed", "committed"] {
      try fails("set_damaged", step: step)
      await flow.look()
      await flow.lookForOlder()
      #expect(stop != nil && stop?.older == nil && stop?.mayMove == false, "\(step)")
      let before = journal
      await flow.move(to: bench.disk)
      #expect(journal == before, "\(step)")
    }
    try Data("{".utf8).write(to: bench.data.appending(path: "restore/journal.json"))
    await flow.look()
    #expect(stop?.line == RestoreTrouble.sentence("journal_damaged"))
    #expect(stop?.mayMove == false && stop?.mayLeave == true)
    #expect(bench.parts.files.reasonToStay() != nil)
  }

  @Test func theReportIsReadOnceAndOnlyThenThisMacTakesTheEpoch() async throws {
    try bench.control.says(.daemonRestoreStatus, Self.report())
    await flow.look()
    guard case .report(let report) = flow.stage else {
      Issue.record("no report: \(flow.stage)")
      return
    }
    #expect(
      report.lines.map(\.symbol).first == "exclamationmark.triangle", "a missing list comes first")
    #expect(report.lines.contains { $0.text.hasPrefix("1 message may have gone out") })
    #expect(report.lines.contains { $0.text.hasPrefix("1 file did not come back") })
    #expect(report.lines.contains { $0.text == "2 files were lost before this backup was made." })
    #expect(report.lines.contains { $0.text.hasPrefix("2 devices need to be paired again") })
    #expect(report.lines.contains { $0.text.hasPrefix("5 things wait") })
    #expect(
      report.lines.last?.text
        == "What you changed by hand in the files of your bots, or put there, may not be in a backup until you have said yes to it."
    )
    #expect(bench.state.now.epoch == nil)

    bench.owner.agrees.withLock { $0 = false }
    await flow.accept(report)
    #expect(flow.stage == .report(report))
    #expect(bench.state.now.epoch == nil)
    #expect(bench.control.params(.daemonRestoreSeen).isEmpty)
    try bench.control.says(.daemonRestoreSeen, #"{"ok":true}"#)
    bench.owner.agrees.withLock { $0 = true }
    await flow.accept(report)
    #expect(bench.state.now.epoch == 1_798_100_000)
    #expect(bench.control.params(.daemonRestoreSeen) == [["epoch": .integer(1_798_100_000)]])
    #expect(bench.control.params(.daemonResume).isEmpty, "reading is not resuming")
    await flow.look()
    #expect(flow.stage == .none)

    // Of an earlier restore, after a later one.
    try bench.state.change { $0.epoch = 1_798_100_001 }
    await flow.accept(report)
    #expect(flow.fault != nil)
  }

  /// Its owner has signed it, so there is nothing to read and the menu keeps "Resume" (R-542, point 20).
  @Test func afterTheWayBackOfAnUpdateNothingIsAsked() async throws {
    try bench.control.says(.daemonRestoreStatus, Self.report(kind: "rollback"))
    // This Mac has the epoch already, and then: it takes it with the next answer of the daemon.
    try bench.state.change { $0.epoch = 1_798_100_000 }
    await flow.look()
    #expect(flow.stage == .none && flow.knowsReport)
    try bench.state.change {
      $0.epoch = 7
      $0.returnsUntil = bench.clock.millis() + 1000
    }
    await flow.look()
    #expect(flow.stage == .none)
  }

  /// Without that word nothing could be signed at this Mac any more.
  @Test func aWayBackThatThisMacCouldNotFollowIsAskedAbout() async throws {
    try bench.control.says(.daemonRestoreStatus, Self.report(kind: "rollback"))
    try bench.state.change {
      $0.epoch = 7
      $0.acceptedRestore = 6
      $0.returnsUntil = bench.clock.millis()
    }
    await flow.look()
    guard case .report(let report) = flow.stage else {
      Issue.record("no report: \(flow.stage)")
      return
    }
    await flow.accept(report)
    #expect(flow.stage == .none && bench.state.now.epoch == 1_798_100_000)
    #expect(bench.service.acceptedRestore == 6, "that one was from a backup")
    #expect(bench.control.params(.daemonRestoreSeen).isEmpty)
    await flow.look()
    #expect(flow.stage == .none)
  }

  /// It counts here all the same, and the next "Resume" at this Mac tells it.
  @Test func aReportThatIsReadWhileTheDaemonIsAwayCounts() async throws {
    try bench.control.says(.daemonRestoreStatus, Self.report())
    await flow.look()
    guard case .report(let report) = flow.stage else {
      Issue.record("no report: \(flow.stage)")
      return
    }
    bench.control.now.withLock { $0.isRunning = false }
    await flow.accept(report)
    #expect(flow.stage == .none && flow.fault == nil)
    #expect(bench.service.acceptedRestore == 1_798_100_000)
  }

  @Test func aReportThatIsReadLateDoesNotSayThatItIsPaused() async throws {
    try bench.control.says(.daemonRestoreStatus, Self.report())
    await flow.look()
    guard case .report(let before) = flow.stage else { return #expect(Bool(false)) }
    #expect(before.pause == "It is paused. Putting it back sent nothing.")
    try bench.control.says(.daemonRestoreStatus, Self.report(resumedAt: 1_798_100_500_000))
    await flow.look()
    guard case .report(let late) = flow.stage else { return #expect(Bool(false)) }
    #expect(!late.pause.contains("is paused"))
    #expect(late.pause.hasPrefix("It was paused until \(BackupModel.day(1_798_100_500_000))"))
  }

  static func report(
    ledger: String = "missing", kind: String = "restore", resumedAt: Int? = nil,
    newer: String? = nil
  ) -> String {
    """
    {"state":"awaiting_owner","journal":null,"report":{"kind":"\(kind)","set":"\(newest)","setAt":1798083000000,
    "epoch":1798100000,"installId":"i","checks":[],"ledgerCopy":"\(ledger)","replayed":3,"remaining":[],
    "unresolved":[],"lost":["\(String(repeating: "a", count: 64))"],"lostBefore":["b","c"],"devicesRevoked":2,"olderThanPurges":1,"expired":0,"unconfirmed":["act_1"],"draftsExpired":0,
    "grantsSuspended":["g1","g2"],"automationsHeld":2,"accountsToSignIn":["a"],
    "settingsToSign":["s"]\(resumedAt.map { ",\"resumedAt\":\($0)" } ?? "")\(newer.map { ",\"newer\":\"\($0)\"" } ?? "")}}
    """
  }
}

final class FakeSeen: @unchecked Sendable {
  var look: RestoreFiles.Look?
}
