import Foundation
import SQLite3
import Testing
import XinuProtocol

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

  private func ready(_ sets: [String] = [older, newest]) throws {
    try bench.backups(key, sets)
    flow.open(bench.disk)
    flow.key.typed = key.text
    flow.isOldHostGone = true
  }
  private var journal: RestoreJournal? {
    if case .underWay(let journal) = bench.parts.files.look() { journal } else { nil }
  }
  private func fails(_ error: String, step: String = "begun") throws {
    var one = try #require(journal)
    (one.error, one.step) = (error, step)
    try bench.parts.files.write(one)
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
    try ready()
    let files = bench.parts.files
    let seen = FakeSeen()
    bench.control.onStart.withLock { $0 = { seen.look = files.look() } }
    await flow.begin()

    #expect(flow.fault == nil)
    #expect(flow.stage == .underWay(stopped: nil))
    let written = try #require(journal)
    #expect(seen.look == .underWay(written), "it was there before the start")
    #expect([written.kind, written.set, written.step] == ["restore", newest, "begun"])
    #expect(written.minEpoch == 42)
    #expect(bench.vault.names == ["backup.key", "provider.d", "push.apns", "vault.recovery_pub"])
    #expect(try bench.service.secrets.backupKey() == key.derive().bundle)
    #expect(bench.state.now.devices["dev_a"]?.revoked == true)
    #expect(bench.state.now.keys["key_a"]?.state == .retired)
    #expect(bench.service.switches.isOn("backup"))
    #expect(bench.place.load()?.folder()?.lastPathComponent == "disk")
    #expect(bench.owner.asked.withLock { $0 } == [.restore(SetName(newest)!.at)])
    let attributes = try FileManager.default.attributesOfItem(
      atPath: bench.data.appending(path: "restore/journal.json").path)
    #expect(attributes[.posixPermissions] as? Int == 0o600)
    #expect(flow.key.typed.isEmpty)
  }

  @Test func theKeyIsInNoFile() async throws {
    try ready()
    await flow.begin()
    let bundle = try key.derive().bundle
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
    try ready()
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
    try ready()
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
    #expect(flow.stage == .underWay(stopped: nil, doing: "Reading the backup."))
  }

  @Test func aClockThatIsBehindIsFound() async throws {
    try ready(["20990101T000000Z-e7-s1"])
    await flow.begin()
    #expect(flow.fault?.contains("clock") == true)
    #expect(journal == nil)
  }

  @Test func aFolderWithoutAWholeBackupIsRefused() throws {
    let refused = { @MainActor in
      flow.open(bench.disk)
      return flow.stage == .none ? flow.fault : nil
    }
    #expect(refused() == "This folder holds no backup.")
    try bench.backups(key, [])
    try bench.scratch.write("disk/sets/\(newest)/db.age", "sealed")
    #expect(refused() == "This folder holds no whole backup.")
    try bench.backups(key, [newest], version: 2)
    #expect(refused() == "This backup is from a newer Xinu Bot.")
    try bench.scratch.write("disk/format.json", "{")
    #expect(refused() == "This backup cannot be read.")
  }

  private let note = "home/bots/a.md"

  /// A new Mac has started once, before its owner said that there is a backup.
  @Test func filesThatNobodyUsedMakeRoom() async throws {
    try database("")
    try bench.scratch.write("data/\(note)", "as it comes")
    try bench.scratch.write("data/logs/a.log", "stays")
    try ready()
    await flow.begin()
    #expect(flow.fault == nil)
    #expect(bench.scratch.files("data") == ["logs/a.log", "restore/journal.json"])
  }

  @Test func dataOfAnOwnerIsNeverTouched() async throws {
    try database("INSERT INTO devices VALUES ('dev_a');")
    try bench.scratch.write("data/\(note)", "mine")
    let before = bench.scratch.files("data")
    try ready()
    await flow.begin()
    #expect(flow.fault == "This Mac already holds an Xinu Bot.")
    #expect(bench.scratch.files("data") == before)
    #expect(bench.vault.names.isEmpty)
    #expect(bench.control.now.withLock { $0.isRunning })

    // In doubt it is somebody's: a database that cannot be read, and files without one.
    try Data("no database".utf8).write(to: bench.data.appending(path: "xinu.db"))
    #expect(DataFolder(url: bench.data).state() == .used)
    try FileManager.default.removeItem(at: bench.data.appending(path: "xinu.db"))
    #expect(DataFolder(url: bench.data).state() == .used)
  }

  @Test func anErrorStaysOnTheScreenWithWhatToDo() async throws {
    try ready()
    await flow.begin()
    try fails("destination_missing")
    bench.control.now.withLock { $0.isRunning = false }
    #expect(bench.parts.files.reasonToStay() != nil, "nothing starts it again by itself")
    await flow.look()
    #expect(flow.stage == .underWay(stopped: "The disk with the backup is not connected."))
    #expect(flow.olderSet() == nil, "another backup would not help")
    let starts = bench.control.now.withLock { $0.starts }
    await flow.tryAgain()
    #expect(bench.control.now.withLock { $0.starts } == starts + 1)

    try fails("set_damaged")
    let next = try #require(flow.olderSet())
    #expect(next.text == older)
    let first = try #require(journal)
    await flow.take(older: next)
    let second = try #require(journal)
    #expect([second.set, second.step] == [older, "begun"])
    #expect(second.error == nil)
    #expect(second.minEpoch == first.minEpoch)

    try fails("set_damaged")
    #expect(flow.olderSet() == nil, "there is none before it")
  }

  /// Rule 23: the word is for the files that were shown, and for nothing else.
  @Test func itGoesOnWithoutTheFilesThatTheOwnerSaw() async throws {
    try ready()
    await flow.begin()
    try fails("set_damaged")
    #expect(flow.lostFiles().isEmpty)
    let (a, b) = (String(repeating: "a", count: 64), String(repeating: "b", count: 64))
    let lost = { (sha: String, more: String) in
      #"{"sha256":"\#(sha)","kind":"picture","at":1798083000000,"thread":"th_1",\#(more)}"#
    }
    try bench.scratch.write(
      "data/restore/staging/lost.json",
      "[\(lost(a, #""talk":"Holiday","name":"a.png""#)),\(lost(b, #""talk":null,"name":null"#))]")
    try fails("files_lost")
    await flow.look()
    let files = flow.lostFiles()
    #expect(files.map(\.title) == ["a.png", "A picture"])
    #expect(files[0].line.hasPrefix("Holiday · "))
    #expect(flow.olderSet()?.text == older, "an older backup may have it")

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
    #expect(flow.stage == .underWay(stopped: nil))
  }

  @Test func onceFilesAreInTheirPlaceNoOtherSetIsTaken() async throws {
    try ready()
    await flow.begin()
    for step in ["placed", "committed", "replayed"] {
      try fails("set_damaged", step: step)
      #expect(flow.olderSet() == nil, "\(step)")
    }
    try Data("{".utf8).write(to: bench.data.appending(path: "restore/journal.json"))
    await flow.look()
    #expect(flow.stage == .underWay(stopped: RestoreTrouble.sentence("journal_damaged")))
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
    #expect(bench.state.now.epoch == nil)

    bench.owner.agrees.withLock { $0 = false }
    await flow.accept(report)
    #expect(flow.stage == .report(report))
    #expect(bench.state.now.epoch == nil)
    bench.owner.agrees.withLock { $0 = true }
    await flow.accept(report)
    #expect(bench.state.now.epoch == 1_798_100_000)
    #expect(bench.control.params(.daemonResume).isEmpty, "reading is not resuming")
    await flow.look()
    #expect(flow.stage == .none)

    // Of an earlier restore, after a later one.
    try bench.state.change { $0.epoch = 1_798_100_001 }
    await flow.accept(report)
    #expect(flow.fault != nil)
  }

  static func report(ledger: String = "missing") -> String {
    """
    {"state":"awaiting_owner","journal":null,"report":{"kind":"restore","set":"\(newest)","setAt":1798083000000,
    "epoch":1798100000,"installId":"i","checks":[],"ledgerCopy":"\(ledger)","replayed":3,"remaining":[],
    "unresolved":[],"lost":["\(String(repeating: "a", count: 64))"],"lostBefore":["b","c"],"devicesRevoked":2,"olderThanPurges":1,"expired":0,"unconfirmed":["act_1"],"draftsExpired":0,
    "grantsSuspended":["g1","g2"],"automationsHeld":2,"accountsToSignIn":["a"],"settingsToSign":["s"]}}
    """
  }
}

final class FakeSeen: @unchecked Sendable {
  var look: RestoreFiles.Look?
}
