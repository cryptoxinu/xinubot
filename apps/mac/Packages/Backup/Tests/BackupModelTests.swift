import Foundation
import HelperTestSupport
import Testing
import XinuProtocol

@testable import Backup
@testable import HelperCore

@MainActor @Suite("backup-window") struct BackupModelTests {
  let bench: Bench
  let model: BackupModel

  init() throws {
    bench = try Bench()
    model = BackupModel(bench.parts)
    try bench.control.says(.daemonBackupConfigure, #"{"ok":true}"#)
    try status("ok")
  }

  private func status(_ state: String, _ sets: String = "") throws {
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"\#(state)","lastGoodAt":1798083000000,"sets":[\#(sets)],"destination":"ok","ledger":"ok"}"#
    )
  }
  private var shown: RecoveryKey? { if case .write(let key) = model.stage { key } else { nil } }
  private func typeBack(_ key: RecoveryKey) {
    guard case .typeBack(_, let groups) = model.stage else { return }
    model.answers = groups.map { key.groups[$0].lowercased() }
  }

  /// Rules 11 and 40.
  @Test func onlyWhoHasThePaperGetsABackup() async throws {
    await model.look()
    #expect(model.stage == .start)
    await model.choose(bench.disk)
    let key = try #require(shown)
    #expect(bench.vault.names.isEmpty && bench.place.load() == nil, "nothing is kept before")
    model.wroteItDown()
    guard case .typeBack(_, let groups) = model.stage else { return #expect(Bool(false)) }
    #expect(Set(groups).count == 3 && groups == groups.sorted())

    typeBack(RecoveryKey.make())
    await model.check()
    #expect(model.fault != nil)
    #expect(bench.vault.names.isEmpty)
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty)

    typeBack(key)
    await model.check()
    #expect(model.stage == .kept)
    #expect(try bench.service.secrets.backupKey() == key.derive().bundle)
    #expect(bench.service.switches.isOn("backup"))
    let told = bench.control.params(.daemonBackupConfigure)
    #expect(told.count == 1)
    let print = try key.derive().bundle.fingerprint
    #expect(told[0]["fingerprint"] == .string(print))
    #expect(model.answers == ["", "", ""])
    for item in bench.vault.items.withLock({ $0 }).values {
      #expect(!String(decoding: item, as: UTF8.self).contains(key.text))
    }
    #expect(bench.scratch.files().isEmpty)
  }

  @Test func theKeyGoesWithTheWindowAndWithTime() async throws {
    await model.look()
    await model.choose(bench.disk)
    let first = try #require(shown)
    model.forget()
    #expect(model.stage == .start)
    await model.choose(bench.disk)
    let second = try #require(shown)
    #expect(first != second, "it is shown once")
    await until { [clock = bench.clock] in clock.waits(BackupModel.shownFor) }
    bench.clock.advance(BackupModel.shownFor)
    while model.stage != .start { await Task.yield() }
    #expect(bench.vault.names.isEmpty)
  }

  @Test func anotherFolderKeepsTheKeyOnPaper() async throws {
    let key = RecoveryKey.make()
    let derived = try key.derive()
    try bench.service.secrets.keepBackupKey(derived.bundle, vaultPoint: derived.vaultPoint)
    bench.place.save(try BackupPlace(bench.disk))
    try bench.state.change { $0.switches.insert("backup") }
    await model.look()
    #expect(model.stage == .kept)
    let other = try bench.scratch.folder("other")
    await model.choose(other)
    #expect(model.stage == .kept)
    #expect(bench.place.load()?.label.hasPrefix("other") == true)
    #expect(try bench.service.secrets.backupKey() == derived.bundle)
    #expect(bench.control.params(.daemonBackupConfigure).count == 1)
  }

  /// The old backups stay where they are, under the old key, and the new one counts once it is on paper.
  @Test func whoLostThePaperGetsANewKeyInANewFolder() async throws {
    try isKept()
    let old = try #require(try bench.service.secrets.backupKey())
    try bench.scratch.write("disk/format.json", #"{"v":1,"fingerprint":"\#(old.fingerprint)"}"#)
    try bench.state.change { $0.switches.insert("backup") }
    await model.look()
    model.askForKey()
    await model.choose(bench.disk, isPaperLost: true)
    #expect(model.fault == "A new key needs a folder without backups.")
    let other = try bench.scratch.folder("other")
    await model.choose(other, isPaperLost: true)
    let key = try #require(shown)
    #expect(try bench.service.secrets.backupKey() == old, "until it is on paper")
    // The window is closed: all is as before.
    model.forget()
    await model.look()
    #expect(model.stage == .kept && bench.place.load()?.folder()?.lastPathComponent == "disk")

    await model.choose(other, isPaperLost: true)
    let second = try #require(shown)
    #expect(second != key)
    model.wroteItDown()
    typeBack(second)
    await model.check()
    #expect(model.stage == .kept && model.fault == nil)
    #expect(try bench.service.secrets.backupKey() == second.derive().bundle)
    #expect(bench.place.load()?.folder()?.lastPathComponent == "other")
    let print = try second.derive().bundle.fingerprint
    #expect(bench.control.params(.daemonBackupConfigure).last?["fingerprint"] == .string(print))
  }

  /// Rule 29: the key from paper is compared here, and the daemon hears only that it may begin.
  @Test func theDrillTakesTheKeyFromPaper() async throws {
    let key = RecoveryKey.make()
    let derived = try key.derive()
    try bench.service.secrets.keepBackupKey(derived.bundle, vaultPoint: derived.vaultPoint)
    bench.place.save(try BackupPlace(bench.disk))
    try bench.control.says(.daemonRestoreDrill, #"{"ok":true}"#)
    let set = #"{"name":"20261224T033000Z-e7-s1","at":1798083000000,"kept":false,"stale":false}"#
    try status("ok", set)
    await model.look()
    #expect(model.mayTryKey)
    model.askForKey()
    model.drill.typed = RecoveryKey.make().text
    await model.tryKey()
    #expect(model.stage == .tryKey && model.fault == "This is the key of another backup.")
    #expect(bench.control.params(.daemonRestoreDrill).isEmpty)

    model.drill.typed = key.text
    try status("running", set)
    await model.tryKey()
    #expect(model.stage == .kept && model.fault == nil && model.drill.typed.isEmpty)
    #expect(bench.control.params(.daemonRestoreDrill) == [[:]])
    #expect(model.headline == "Trying your whole backup" && !model.mayTryKey)
    // It ended without having passed.
    try status("ok", set)
    await model.look()
    #expect(model.fault == "The backup did not open as it was written.")

    model.askForKey()
    model.drill.typed = key.text
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"ok","lastDrillAt":1798083000000,"sets":[\#(set)],"destination":"ok","ledger":"ok"}"#
    )
    await model.tryKey()
    #expect(model.fault == nil && model.drillSince == nil)
    #expect(model.line.contains("Tried with your key"))
    // Closing the window takes a key that was typed away.
    model.askForKey()
    model.drill.typed = key.text
    model.forget()
    #expect(model.drill.typed.isEmpty && model.stage == .kept)
  }

  @Test func theBackupsOfSomebodyElseAreLeftAlone() async throws {
    try bench.backups(RecoveryKey.make(), ["20261224T033000Z-e7-s1"])
    let before = bench.scratch.files("disk")
    await model.look()
    await model.choose(bench.disk)
    #expect(model.stage == .start)
    #expect(model.fault == "This folder holds the backups of another Xinu Bot.")
    #expect(bench.scratch.files("disk") == before)
  }

  @Test func aFolderWithOtherThingsGetsOneInside() async throws {
    try bench.scratch.write("disk/photo.jpg", "mine")
    #expect(try BackupPlace.root(in: bench.disk).lastPathComponent == BackupPlace.folderName)
    #expect(try BackupPlace.root(in: bench.scratch.folder("empty")).lastPathComponent == "empty")
  }

  /// The place was chosen while the daemon was down.
  @Test func theDaemonIsToldWhenItComesBack() async throws {
    let derived = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(derived.bundle, vaultPoint: derived.vaultPoint)
    bench.place.save(try BackupPlace(bench.disk))
    bench.control.now.withLock { $0.isRunning = false }
    await model.look()
    #expect(model.headline == "Xinu Bot does not answer")
    bench.control.now.withLock { $0.isRunning = true }
    try status("not_configured")
    await model.look()
    #expect(bench.control.params(.daemonBackupConfigure).count == 1)
    try status("running")
    await model.look()
    #expect(bench.control.params(.daemonBackupConfigure).count == 1)
  }

  private func isKept() throws {
    let derived = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(derived.bundle, vaultPoint: derived.vaultPoint)
    bench.place.save(try BackupPlace(bench.disk))
  }

  /// Rule 5: the backup still has it, so one button brings it back.
  @Test func aDamagedFileThatTheBackupHasIsPutBack() async throws {
    try isKept()
    try bench.control.says(.daemonBackupPutBack, #"{"ok":true}"#)
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"damaged","filesLost":1,"filesToPutBack":2,"sets":[],"destination":"ok","ledger":"ok"}"#
    )
    await model.look()
    #expect(model.headline == "Some of your files are damaged")
    #expect(model.gone == 1 && model.toPutBack == 2)
    try status("running")
    await model.putBack()
    #expect(bench.control.params(.daemonBackupPutBack) == [[:]])
    #expect(model.fault == nil && model.toPutBack == 0 && model.headline == "Copying now")
    // What is damaged only over there is sent again without anybody.
    try status("damaged")
    await model.look()
    #expect(model.headline == "The backup repairs itself")
  }

  /// Rule 5: nobody has it any more, and the owner has read of how many.
  @Test func aLostFileIsLetGoWithTheCountThatWasShown() async throws {
    try isKept()
    try bench.control.says(.daemonBackupLetGo, #"{"ok":true}"#)
    try status("ok")
    await model.look()
    await model.letGo()
    #expect(bench.control.params(.daemonBackupLetGo).isEmpty, "there is none")
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"damaged","filesLost":2,"sets":[],"destination":"ok","ledger":"ok"}"#)
    await model.look()
    try status("ok")
    await model.letGo()
    #expect(bench.control.params(.daemonBackupLetGo) == [["files": .integer(2)]])
    #expect(model.fault == nil && model.gone == 0 && model.headline == "Your backup is up to date")
  }

  /// Rule 34: the one that the owner sits at goes on.
  @Test func ofTwoCopiesTheOwnerChoosesThisOne() async throws {
    try isKept()
    try status("second_copy")
    await model.look()
    #expect(model.isSecondCopy && model.headline == "Another copy of this Mac backs up here")
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty, "not by itself")
    try status("running")
    await model.goOnHere()
    #expect(bench.control.params(.daemonBackupConfigure).count == 1 && !model.isSecondCopy)
  }

  /// Rule 21: the owner alone, and for the one that was shown.
  @Test func aSetThatStillHoldsWhatWasPurgedGoesOnTheOwnersWord() async throws {
    let derived = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(derived.bundle, vaultPoint: derived.vaultPoint)
    bench.place.save(try BackupPlace(bench.disk))
    let set = { (kept: Bool) in
      #"{"name":"20261224T033000Z-e7-s1","at":1798083000000,"kept":\#(kept),"stale":true}"#
    }
    try status("ok", set(false))
    try bench.control.says(.daemonBackupKeep, #"{"ok":true}"#)
    await model.look()
    let one = try #require(model.stale.first)
    bench.owner.agrees.withLock { $0 = false }
    await model.decide(one, keep: false)
    #expect(bench.control.params(.daemonBackupKeep).isEmpty)
    bench.owner.agrees.withLock { $0 = true }
    await model.decide(one, keep: false)
    #expect(
      bench.control.params(.daemonBackupKeep) == [["set": .string(one.name), "keep": .bool(false)]])
    #expect(
      bench.owner.asked.withLock { $0.last }
        == .deleteBackup(Date(timeIntervalSince1970: 1_798_083_000)))
    try status("ok", set(true))
    await model.look()
    #expect(model.stale.isEmpty)
  }

  @Test func aReportThatNobodyReadLeadsHere() async throws {
    try bench.control.says(.daemonRestoreStatus, RestoreFlowTests.report())
    await model.look()
    #expect(model.isAsking)
  }

  @Test func aMacThatWasUsedDoesNotOfferARestore() async throws {
    await model.look()
    #expect(model.mayRestore)
    try bench.state.change { $0.devices["d"] = .init(name: "a", kind: "phone", signPub: "p") }
    #expect(!model.mayRestore)
  }
}
