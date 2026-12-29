import Foundation
import HelperTestSupport
import Installations
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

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

  /// The panel, and then the page that says what it means.
  private func pick(_ folder: URL, isPaperLost: Bool = false) async {
    await model.choose(folder, isPaperLost: isPaperLost)
    await model.confirmChoice()
  }

  /// Rules 11 and 40.
  @Test func onlyWhoHasThePaperGetsABackup() async throws {
    await model.look()
    #expect(model.stage == .start)
    await pick(bench.disk)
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
    #expect(try bench.service.secrets.backupKey() == key.derive())
    #expect(bench.service.switches.isOn("backup"))
    let told = bench.control.params(.daemonBackupConfigure)
    #expect(told.count == 1)
    let print = try key.derive().fingerprint
    #expect(told[0]["fingerprint"] == .string(print))
    #expect(model.answers == ["", "", ""])
    for item in bench.vault.items.withLock({ $0 }).values {
      #expect(!String(decoding: item, as: UTF8.self).contains(key.text))
    }
    #expect(bench.scratch.files().isEmpty)
  }

  @Test func theKeyGoesWithTheWindowAndWithTime() async throws {
    await model.look()
    await pick(bench.disk)
    let first = try #require(shown)
    model.forget()
    #expect(model.stage == .start)
    await pick(bench.disk)
    let second = try #require(shown)
    #expect(first != second, "it is shown once")
    await until { [clock = bench.clock] in clock.waits(BackupModel.shownFor) }
    bench.clock.advance(BackupModel.shownFor)
    while model.stage != .start { await Task.yield() }
    #expect(model.fault?.contains("Throw the paper away") == true)
    #expect(bench.vault.names.isEmpty)
  }

  enum Break: CaseIterable { case lock, time, window, showAgain, lockAndSilence }

  /// The disk answers late, and meanwhile the owner was told that the key was not used, or has left the page.
  @Test(arguments: Break.allCases)
  func aKeyThatWasGivenUpWhileTheDiskWasSlowIsNotUsed(_ end: Break) async throws {
    let slow = DispatchQueue(label: "xinu.test.slow-disk", attributes: .concurrent)
    let model = BackupModel(bench.parts(diskOn: slow))
    await model.look()
    await model.choose(bench.disk)
    await model.confirmChoice()
    guard case .write(let key) = model.stage else { return #expect(Bool(false)) }
    await until { [clock = bench.clock] in clock.waits(BackupModel.shownFor) }
    let rest = DiskLook.patience / 2
    bench.clock.advance(BackupModel.shownFor - rest)
    model.wroteItDown()
    guard case .typeBack(_, let groups) = model.stage else { return #expect(Bool(false)) }
    model.answers = groups.map { key.groups[$0] }

    slow.suspend()
    let saving = Task { await model.check() }
    await until { [clock = bench.clock] in clock.waits(DiskLook.patience) }
    switch end {
    case .lock, .lockAndSilence: model.forget(saying: true)
    case .time:
      bench.clock.advance(rest)
      while model.stage != .start { await Task.yield() }
    case .window: model.forget()
    case .showAgain: model.showAgain()
    }
    if end == .lockAndSilence {
      bench.clock.advance(DiskLook.patience)
      await saving.value
    }
    slow.resume()
    await saving.value

    #expect(bench.vault.names.isEmpty && bench.place.load() == nil)
    #expect(!bench.service.switches.isOn("backup"))
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty)
    #expect(model.stage == (end == .showAgain ? .write(key) : .start))
    let isTold = model.fault?.contains("Throw the paper away") == true
    #expect(isTold == [.lock, .time, .lockAndSilence].contains(end))
  }

  @Test func anotherFolderThatWasGivenUpWhileTheDiskWasSlowIsNotUsed() async throws {
    try isKept()
    let slow = DispatchQueue(label: "xinu.test.slow-disk", attributes: .concurrent)
    let model = BackupModel(bench.parts(diskOn: slow))
    await model.look()
    let other = try bench.scratch.folder("other")
    await model.choose(other)
    slow.suspend()
    let saving = Task { await model.confirmChoice() }
    await until { [clock = bench.clock] in clock.waits(DiskLook.patience) }
    let before = bench.place.load()
    model.leaveChoice()
    slow.resume()
    await saving.value
    #expect(bench.place.load() == before)
    #expect(try before?.folder()?.lastPathComponent == "disk")
    #expect(model.stage == .kept)
  }

  /// The key is in the Keychain, and so the page never says any more that the paper is for nothing.
  @Test func onceTheKeyIsKeptThePaperCounts() async throws {
    await model.look()
    await pick(bench.disk)
    let key = try #require(shown)
    model.wroteItDown()
    typeBack(key)
    // The key, its public half and the place, and then the switch is not written.
    bench.killer.after(4)
    await model.check()
    #expect(bench.killer.hasKilled)
    bench.killer.after(nil)
    #expect(try bench.service.secrets.backupKey() == key.derive())
    #expect(model.stage == .kept && model.fault != nil)
    model.forget(saying: true)
    #expect(model.stage == .kept && model.fault?.contains("Throw the paper away") != true)
  }

  @Test func aQuietWordIsStrongerWithIncreaseContrast() {
    #expect(
      Tone.appearances.map { Ink.quiet.colour(in: $0).alphaComponent } == [0.66, 0.64, 0.78, 0.78])
    #expect(
      Tone.appearances.map { Ink.quiet.colour(in: $0).redComponent < 0.5 }
        == [true, false, true, false])
  }

  @Test func anotherFolderKeepsTheKeyOnPaper() async throws {
    let key = RecoveryKey.make()
    let derived = try key.derive()
    try bench.service.secrets.keepBackupKey(derived)
    bench.place.save(try BackupPlace(bench.disk))
    try bench.state.change { $0.switches.insert("backup") }
    await model.look()
    #expect(model.stage == .kept)
    let other = try bench.scratch.folder("other")
    await pick(other)
    #expect(model.stage == .kept)
    #expect(bench.place.load()?.label.hasPrefix("other") == true)
    #expect(try bench.service.secrets.backupKey() == derived)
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
    await pick(bench.disk, isPaperLost: true)
    #expect(model.fault == "A new key needs a folder without backups.")
    let other = try bench.scratch.folder("other")
    await model.choose(other, isPaperLost: true)
    guard case .confirm(let choice) = model.stage else { return #expect(Bool(false)) }
    #expect(
      choice.isPaperLost && choice.isNewKey, "the page says what the new paper does not open yet")
    await model.confirmChoice()
    let key = try #require(shown)
    #expect(try bench.service.secrets.backupKey() == old, "until it is on paper")
    // The window is closed: all is as before.
    model.forget()
    await model.look()
    #expect(try model.stage == .kept && bench.place.load()?.folder()?.lastPathComponent == "disk")

    await pick(other, isPaperLost: true)
    let second = try #require(shown)
    #expect(second != key)
    model.wroteItDown()
    typeBack(second)
    await model.check()
    #expect(model.stage == .kept && model.fault == nil)
    #expect(try bench.service.secrets.backupKey() == second.derive())
    #expect(try bench.place.load()?.folder()?.lastPathComponent == "other")
    let print = try second.derive().fingerprint
    #expect(bench.control.params(.daemonBackupConfigure).last?["fingerprint"] == .string(print))
  }

  /// Rule 29: the key from paper is compared here, and the daemon hears only that it may begin.
  @Test func theDrillTakesTheKeyFromPaper() async throws {
    let key = RecoveryKey.make()
    let derived = try key.derive()
    try bench.service.secrets.keepBackupKey(derived)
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
    #expect(model.fault == "The test was stopped before its end. Try your key again.")
    let point = try key.vaultKey().publicKey.x963Representation
    #expect(bench.opening.held.withLock { $0 } == [point, nil])
    #expect(bench.opening.tries.withLock { $0 } == 0)

    model.askForKey()
    model.drill.typed = key.text
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"ok","lastDrillAt":1798083000000,"sets":[\#(set)],"destination":"ok","ledger":"ok"}"#
    )
    await model.tryKey()
    #expect(model.fault == nil && model.drillSince == nil)
    #expect(model.line.contains("Tried with your key"))
    #expect(bench.opening.held.withLock { $0 } == [point, nil, point, nil])
    #expect(bench.opening.tries.withLock { $0 } == 1)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
    // The backup opens and the vault in it does not.
    model.askForKey()
    model.drill.typed = key.text
    bench.opening.fault.withLock { $0 = HelperFailure(.toolFailed, "the vault does not open") }
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"ok","lastDrillAt":1798083060000,"sets":[\#(set)],"destination":"ok","ledger":"ok"}"#
    )
    await model.tryKey()
    #expect(model.fault == "The vault does not open.")
    #expect(bench.opening.held.withLock { $0.last } == .some(nil))
    // Closing the window takes a key that was typed away.
    model.askForKey()
    model.drill.typed = key.text
    model.forget()
    #expect(model.drill.typed.isEmpty && model.stage == .kept)
  }

  private func legacyBundle(_ key: RecoveryKey) throws -> KeyBundle {
    let derived = try key.derive()
    return KeyBundle(
      ageIdentity: derived.ageIdentity, macKey: derived.macKey,
      fingerprint: derived.fingerprint, vaultPoint: derived.vaultPoint)
  }

  private func beginLegacyDrill(_ key: RecoveryKey) async throws -> KeyBundle {
    let legacy = try legacyBundle(key)
    try bench.service.secrets.keepBackupKey(legacy)
    bench.place.save(try BackupPlace(bench.disk))
    try bench.control.says(.daemonRestoreDrill, #"{"ok":true}"#)
    try bench.control.says(.daemonBackupLook, #"{"ok":true}"#)
    let set = #"{"name":"20261224T033000Z-e7-s1","at":1798083000000,"kept":false,"stale":false}"#
    try status("ok", set)
    await model.look()
    model.askForKey()
    model.drill.typed = key.text
    try status("running", set)
    await model.tryKey()
    #expect(model.drillSince == 0 && model.drill.typed.isEmpty)
    #expect(try bench.service.secrets.backupKey() == legacy)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"ok","lastDrillAt":1798083000000,"sets":[\#(set)],"destination":"ok","ledger":"ok"}"#
    )
    return legacy
  }

  @Test func aGoodDrillGivesTheNextExportBothLocks() async throws {
    let key = RecoveryKey.make()
    _ = try await beginLegacyDrill(key)
    let recovery = try #require(try key.derive().exportPub)
    let secrets = bench.service.secrets
    // Read the same item the daemon sees, at the moment it is asked to refresh.
    bench.control.onBackupLook.withLock { look in
      look = {
        let bytes = Data(try secrets.get("backup.key").utf8)
        let bundle = try JSONDecoder().decode(KeyBundle.self, from: bytes)
        let locks = ExportLocks(key: try ExportKey().recipient, recovery: bundle.exportPub)
        #expect(locks.recovery == recovery && locks.key != recovery)
      }
    }
    model.forget()
    await model.follow(isPaused: false)
    #expect(model.fault == nil && model.drillSince == nil)
    #expect(bench.opening.tries.withLock { $0 } == 1)
    let later = try bench.restarted()
    #expect(try later.service.secrets.backupKey() == key.derive())
    await model.look()
    #expect(bench.control.params(.daemonBackupLook) == [[:]])
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty)
  }

  @Test(arguments: [true, false], [true, false])
  func aMissedRefreshIsTriedAgainWithoutAnotherBackup(windowOpen: Bool, restart: Bool) async throws
  {
    let paper = RecoveryKey.make()
    _ = try await beginLegacyDrill(paper)
    bench.control.now.withLock { $0.answers[.daemonBackupLook] = nil }
    await model.look()
    #expect(model.drillSince == nil && model.fault != nil)
    #expect(try bench.service.secrets.backupKey() == paper.derive())
    #expect(bench.control.params(.daemonBackupLook) == [[:]])
    #expect(bench.opening.held.withLock { $0.last } == .some(nil))

    // The paper is gone. Only the request to read the saved key is still owed.
    if !windowOpen { model.forget() }
    bench.killer.after(1)
    try bench.control.says(.daemonBackupLook, #"{"ok":false}"#)
    await model.follow(isPaused: false)
    #expect(model.fault != nil && !bench.killer.hasKilled)
    let host = restart ? try bench.restarted() : bench
    let next = restart ? BackupModel(host.parts) : model
    if restart {
      // Round-trip the setting as the real Host does. No backup or ledger copy is due.
      let reminder = try #require(host.place.load())
      let saved = try JSONEncoder().encode(reminder)
      host.place.save(try JSONDecoder().decode(BackupPlace.self, from: saved))
      let set = #"{"name":"20270115T080000Z-e7-s1","at":1800000000000,"kept":false,"stale":false}"#
      try host.control.says(
        .daemonBackupStatus,
        #"{"state":"ok","lastGoodAt":1800000000000,"sets":[\#(set)],"destination":"ok","ledger":"ok"}"#
      )
    }
    host.killer.after(2)  // Only clearing the reminder may write.
    let secrets = host.service.secrets
    let published = Mutex<String?>(nil)
    host.control.onBackupLook.withLock { look in
      look = {
        let bytes = Data(try secrets.get("backup.key").utf8)
        let key = try JSONDecoder().decode(KeyBundle.self, from: bytes)
        published.withLock { $0 = key.exportPub }
      }
    }
    try host.control.says(.daemonBackupLook, #"{"ok":true}"#)
    if windowOpen { await next.look() } else { await next.follow(isPaused: false) }
    #expect(next.fault == nil)
    let recipient = try #require(published.withLock { $0 })
    let key = ExportKey()
    let locks = ExportLocks(key: try key.recipient, recovery: recipient)
    let (bytes, _) = try PaperForm.read(key.text, as: [.export])
    #expect(try ExportKey(bytes: bytes)?.recipient == locks.key)
    #expect(try RecoveryKey(typed: paper.text).derive().exportPub == locks.recovery)
    #expect(locks.key != locks.recovery)

    await next.follow(isPaused: false)
    await next.look()
    #expect(host.control.params(.daemonBackupLook).count == (restart ? 1 : 3))
    #expect(host.control.params(.daemonBackupConfigure).isEmpty)
    if restart { #expect(host.control.params(.daemonRestoreDrill).isEmpty) }
    #expect(bench.control.params(.daemonRestoreDrill) == [[:]])
    #expect(bench.opening.tries.withLock { $0 } == 1 && !host.killer.hasKilled)
    let later = try host.restarted()
    await BackupModel(later.parts).follow(isPaused: false)
    #expect(later.control.params(.daemonBackupLook).isEmpty)
  }

  @Test func aRestartChecksTheRecipientEvenWhenTheBackupFingerprintMatches() async throws {
    let legacy = try await beginLegacyDrill(.make())
    bench.control.now.withLock { $0.answers[.daemonBackupLook] = nil }
    await model.follow(isPaused: false)
    #expect(model.fault != nil)
    let other = KeyBundle(
      ageIdentity: legacy.ageIdentity, macKey: legacy.macKey, fingerprint: legacy.fingerprint,
      vaultPoint: legacy.vaultPoint, exportPub: try RecoveryKey.make().derive().exportPub)
    try bench.service.secrets.keepBackupKey(other)
    let later = try bench.restarted()
    await BackupModel(later.parts).follow(isPaused: false)
    #expect(later.control.params(.daemonBackupLook).isEmpty)
    #expect(try later.service.secrets.backupKey() == other)
    #expect(later.place.load()?.pendingRecipientHash == nil)
  }

  @Test func aRefreshIsNoLongerOwedForAReplacedKey() async throws {
    _ = try await beginLegacyDrill(.make())
    bench.control.now.withLock { $0.answers[.daemonBackupLook] = nil }
    await model.follow(isPaused: false)
    #expect(model.fault != nil)
    let other = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(other)
    try bench.control.says(.daemonBackupLook, #"{"ok":true}"#)
    await model.follow(isPaused: false)
    #expect(model.fault == nil)
    #expect(try bench.service.secrets.backupKey() == other)
    #expect(bench.control.params(.daemonBackupLook) == [[:]])
  }

  @Test func anEarlierDrillCannotStandForOneThatNeverStarted() async throws {
    let paper = RecoveryKey.make()
    let legacy = try legacyBundle(paper)
    try bench.service.secrets.keepBackupKey(legacy)
    bench.place.save(try BackupPlace(bench.disk))
    let set = #"{"name":"20261224T033000Z-e7-s1","at":1798083000000,"kept":false,"stale":false}"#
    try status("ok", set)
    await model.look()
    model.askForKey()
    model.drill.typed = paper.text
    bench.control.now.withLock { $0.answers[.daemonBackupStatus] = nil }
    await model.look()
    try bench.control.says(.daemonRestoreDrill, #"{"ok":true}"#)
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"ok","lastDrillAt":1798083000000,"sets":[\#(set)],"destination":"ok","ledger":"ok"}"#
    )
    await model.tryKey()
    #expect(bench.control.params(.daemonRestoreDrill).isEmpty)
    #expect(model.stage == .tryKey && model.fault != nil)
    try bench.control.says(.daemonRestoreDrill, #"{"ok":false}"#)
    await model.tryKey()
    #expect(bench.control.params(.daemonRestoreDrill) == [[:]])
    #expect(model.stage == .tryKey && !model.drill.typed.isEmpty)
    #expect(bench.opening.held.withLock { $0.isEmpty })
    #expect(try bench.service.secrets.backupKey() == legacy)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
  }

  @Test func aFailedDrillLeavesTheLegacyKeyAlone() async throws {
    let legacy = try await beginLegacyDrill(.make())
    try status("ok")
    await model.look()
    #expect(model.fault != nil && model.drillSince == nil)
    #expect(try bench.service.secrets.backupKey() == legacy)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
  }

  @Test func aVaultThatDoesNotOpenLeavesTheLegacyKeyAlone() async throws {
    let legacy = try await beginLegacyDrill(.make())
    bench.opening.fault.withLock { $0 = HelperFailure(.toolFailed, "the vault does not open") }
    await model.look()
    #expect(model.fault == "The vault does not open.")
    #expect(try bench.service.secrets.backupKey() == legacy)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
  }

  @Test func aDrillCannotUpgradeAnotherKey() async throws {
    _ = try await beginLegacyDrill(.make())
    let other = try legacyBundle(.make())
    try bench.service.secrets.keepBackupKey(other)
    await model.look()
    #expect(try bench.service.secrets.backupKey() == other)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
  }

  @Test(arguments: [1, 2])
  func aFailedWriteDoesNotAnnounceAnUpgrade(failure: Int) async throws {
    let legacy = try await beginLegacyDrill(.make())
    bench.killer.after(failure)  // The reminder, then the upgraded key.
    await model.look()
    #expect(bench.killer.hasKilled && model.fault != nil)
    let later = try bench.restarted()
    await BackupModel(later.parts).follow(isPaused: false)
    #expect(try bench.service.secrets.backupKey() == legacy)
    #expect(bench.control.params(.daemonBackupLook).isEmpty)
    #expect(later.control.params(.daemonBackupLook).isEmpty)
    #expect(later.place.load()?.pendingRecipientHash == nil)
    #expect(bench.opening.held.withLock { $0.last } == .some(nil))
  }

  @Test func theBackupsOfSomebodyElseAreLeftAlone() async throws {
    try bench.backups(RecoveryKey.make(), ["20261224T033000Z-e7-s1"])
    let before = bench.scratch.files("disk")
    await model.look()
    await pick(bench.disk)
    #expect(model.stage == .start)
    #expect(
      model.fault
        == "This folder holds backups under another key. To bring them back, choose “Restore from a Backup…”."
    )
    #expect(bench.scratch.files("disk") == before)
  }

  @Test func aFolderWithOtherThingsGetsOneInside() async throws {
    try bench.scratch.write("disk/photo.jpg", "mine")
    #expect(try BackupPlace.root(in: bench.disk).lastPathComponent == BackupPlace.folderName)
    #expect(try BackupPlace.root(in: bench.scratch.folder("empty")).lastPathComponent == "empty")
  }

  /// The place was chosen while the daemon was down.
  /// R-252: on the computer of another person the folder is chosen here, and the key comes from their own device.
  @Test(
    "key.never_at_host: no key is shown or asked for, and the backups begin when theirs is here")
  func onAnotherPersonsComputerNoKeyIsShown() async throws {
    let record = HostedRecord(
      generation: 1, accountUUID: UUID().uuidString, uid: 21_001, account: "xinuhosted1",
      volumeUUID: UUID().uuidString, dataRoot: "/x", releaseDir: "/y", operatorName: "Kim",
      limits: .init(diskGB: 30, peakMB: 3500, runs: 2), nightlyHour: 4)
    let bench = try Bench(installation: ThisInstallation(record))
    try bench.control.says(.daemonBackupConfigure, #"{"ok":true}"#)
    let model = BackupModel(bench.parts)
    await model.look()
    await model.choose(bench.disk)
    await model.confirmChoice()
    #expect(model.stage == .start && model.waitsForKey && model.fault == nil)
    #expect(try bench.place.load() != nil && bench.service.secrets.backupKey() == nil)
    await model.follow(isPaused: false)
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty)

    let derived = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(derived)
    await model.follow(isPaused: false)
    await model.look()
    #expect(bench.control.params(.daemonBackupConfigure).count == 1)
    #expect(model.stage == .kept && !model.mayTryKey)
    model.askForKey()
    #expect(model.stage == .kept)
  }

  @Test func theDaemonIsToldWhenItComesBack() async throws {
    let derived = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(derived)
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

  /// R-546 (BR-23): Xinu Bot was stopped, and no window is open when it is back.
  @Test func whatWasChosenWhileItWasStoppedIsToldAtTheNextStart() async throws {
    try isKept()
    try bench.state.change { $0.switches.insert("backup") }
    await model.look()
    await model.tellPlace()
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty, "nothing was chosen")
    let key = try #require(try bench.service.secrets.backupKey())

    bench.control.falls(nil)
    await pick(try bench.scratch.folder("other"))
    #expect(model.stage == .kept && model.fault == nil)
    await model.tellPlace()
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty, "nobody is there to hear it")

    // Xinu Host ended too.
    let later = try bench.restarted()
    try later.control.says(.daemonBackupConfigure, #"{"ok":true}"#)
    let next = BackupModel(later.parts)
    await next.follow(isPaused: false)
    await next.follow(isPaused: false)
    let told = later.control.params(.daemonBackupConfigure)
    try #require(told.count == 1)
    #expect(told[0]["fingerprint"] == .string(key.fingerprint))
    let label = try #require(later.place.load()).label
    #expect(told[0]["label"] == .string(label) && label.hasPrefix("other"))
  }

  /// The same for a key alone, and an answer that does not come.
  @Test func theNoteGoesOnlyWithTheAnswer() async throws {
    try isKept()
    try bench.state.change { $0.switches.insert("backup") }
    await model.look()
    bench.control.falls(nil)
    await pick(try bench.scratch.folder("other"), isPaperLost: true)
    model.wroteItDown()
    guard case .typeBack(let key, _) = model.stage else { return #expect(Bool(false)) }
    typeBack(key)
    await model.check()
    #expect(model.stage == .kept && model.fault == nil)

    await bench.control.start()
    bench.control.now.withLock { $0.answers[.daemonBackupConfigure] = nil }
    await model.tellPlace()
    #expect(bench.place.load()?.owesTelling == true, "it had no answer")
    try bench.control.says(.daemonBackupConfigure, #"{"ok":true}"#)
    await model.tellPlace()
    await model.tellPlace()
    await model.look()
    let told = bench.control.params(.daemonBackupConfigure)
    #expect(told.count == 2, "once without an answer, and once with one")
    let print = try key.derive().fingerprint
    #expect(told.last?["fingerprint"] == .string(print))
    #expect(bench.place.load()?.owesTelling == nil)
  }

  private func isKept() throws {
    let derived = try RecoveryKey.make().derive()
    try bench.service.secrets.keepBackupKey(derived)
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
    try bench.service.secrets.keepBackupKey(derived)
    bench.place.save(try BackupPlace(bench.disk))
    let set = { (kept: Bool, stale: Bool) in
      #"{"name":"20261224T033000Z-e7-s1","at":1798083000000,"kept":\#(kept),"stale":\#(stale)}"#
    }
    try status("ok", set(false, true))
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
    try status("ok", set(true, false))
    await model.look()
    #expect(model.stale.isEmpty)
    // Something else was purged after that, so the owner is asked again.
    try status("ok", set(true, true))
    await model.look()
    let again = try #require(model.stale.first)
    await model.decide(again, keep: true)
    #expect(
      bench.control.params(.daemonBackupKeep).last
        == ["set": .string(one.name), "keep": .bool(true)])
  }

  @Test func aReportThatNobodyReadLeadsHere() async throws {
    try bench.control.says(.daemonRestoreStatus, RestoreFlowTests.report())
    await model.look()
    #expect(model.isAsking)
  }

  /// BR-18: read or resumed on a phone, the menu learns of it without the window.
  @Test func theMenuLooksUntilNothingIsOwed() async throws {
    #expect(model.owesLook)
    try bench.control.says(.daemonRestoreStatus, RestoreFlowTests.report())
    await model.lookAtRestore()
    #expect(model.isAsking && model.owesLook)
    guard case .report(let report) = model.restore.stage else { return #expect(Bool(false)) }
    await model.restore.accept(report)
    await model.lookAtRestore()
    #expect(!model.isAsking && !model.owesLook)

    let looks = { [bench] in bench.control.params(.daemonRestoreStatus).count }
    let before = looks()
    await model.follow(isPaused: false)
    #expect(looks() == before, "nothing is owed")
    await model.follow(isPaused: true)
    #expect(looks() == before + 1, "a restore may have paused it")
  }

  // -- R-546 (BR-4)

  @Test func eachNewPlaceAndEachNewKeyIsSignedFor() async throws {
    try isKept()
    try bench.state.change { $0.switches.insert("backup") }
    await model.look()
    let key = try bench.service.secrets.backupKey()
    let other = try bench.scratch.folder("other")
    bench.owner.agrees.withLock { $0 = false }
    await pick(other)
    await pick(other, isPaperLost: true)
    #expect(shown == nil)
    #expect(try bench.service.secrets.backupKey() == key)
    #expect(try bench.place.load()?.folder()?.lastPathComponent == "disk")
    #expect(bench.control.params(.daemonBackupConfigure).isEmpty)
    let name = try BackupPlace.label(of: other)
    #expect(
      bench.owner.asked.withLock { $0 }
        == [.backUp(to: name, newKey: false), .backUp(to: name, newKey: true)])

    // The daemon hears of each, and tells the devices.
    bench.owner.agrees.withLock { $0 = true }
    model.leaveChoice()
    await pick(other)
    #expect(try bench.place.load()?.folder()?.lastPathComponent == "other")
    #expect(bench.control.params(.daemonBackupConfigure).count == 1)
    #expect(bench.owner.asked.withLock { $0.count } == 3)
  }

  /// BR-15: before the hand, what it means.
  @Test func theOldBackupsAreNamedBeforeAnotherFolderIsTaken() async throws {
    try isKept()
    await model.look()
    let other = try bench.scratch.folder("other")
    await model.choose(other)
    guard case .confirm(let choice) = model.stage else { return #expect(Bool(false)) }
    #expect(choice.before == bench.place.load()?.label && !choice.isNewKey)
    #expect(bench.owner.asked.withLock { $0.isEmpty })
    model.leaveChoice()
    #expect(model.stage == .kept)
    await model.confirmChoice()
    #expect(bench.owner.asked.withLock { $0.isEmpty }, "it was left")
  }

  // -- What is so, and what to do (BR-9, 13, 14)

  @Test func theReasonIsTheDaemons() async throws {
    try isKept()
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"failed","sets":[],"destination":"not_as_written","reason":"This disk does not keep what is written. Use another one.","ledger":"ok"}"#
    )
    await model.look()
    #expect(model.headline == "The last backup did not work")
    #expect(model.reason == "This disk does not keep what is written. Use another one.")
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"failed","sets":[],"destination":"copy_damaged","reason":"r","ledger":"ok"}"#)
    await model.look()
    #expect(model.headline == "The data on this Mac is damaged" && model.isDataDamaged)
    try status("superseded")
    await model.look()
    #expect(model.reason?.contains("restore the newest backup") == true)
    bench.control.falls("Xinu Bot stopped at the step store.")
    await model.look()
    #expect(model.headline == "Xinu Bot is not running")
    #expect(model.reason == "Xinu Bot stopped at the step store.")
    await model.startAgain()
    #expect(model.stillness == nil)
  }

  @Test func aDiskThatCannotBeReadIsNotCalledAway() async throws {
    try isKept()
    try await bench.scratch.closed("disk") {
      await model.look()
      #expect(model.headline == "The backup disk cannot be used right now")
      #expect(model.reason == sentence(PlaceFault.unreadable) && !model.mayTryKey)
    }
    await model.look()
    #expect(model.diskFault == nil && model.headline == "Your backup is up to date")
  }

  /// A backup was under way, and nobody types 56 letters twice for that.
  @Test func aKeyThatCouldNotBeTriedStaysTyped() async throws {
    let key = RecoveryKey.make()
    try bench.service.secrets.keepBackupKey(key.derive())
    bench.place.save(try BackupPlace(bench.disk))
    let set = #"{"name":"20261224T033000Z-e7-s1","at":1798083000000,"kept":false,"stale":false}"#
    try status("running", set)
    await model.look()
    #expect(!model.mayTryKey)
    try status("ok", set)
    await model.look()
    model.askForKey()
    model.drill.typed = key.text
    await model.tryKey()
    #expect(model.fault != nil && model.stage == .tryKey && model.drill.typed == key.text)
    // It ran, and the daemon says why it did not pass.
    try bench.control.says(.daemonRestoreDrill, #"{"ok":true}"#)
    try bench.control.says(
      .daemonBackupStatus,
      #"{"state":"ok","sets":[\#(set)],"destination":"ok","testReason":"This Mac has too little room for the test.","ledger":"ok"}"#
    )
    await model.tryKey()
    #expect(model.fault == "This Mac has too little room for the test.")
    #expect(model.drillSince == nil && model.drill.typed.isEmpty)
  }

  @Test func aListThatNobodyCouldGiveIsNotEmpty() async throws {
    try bench.control.says(.daemonLossList, #"{"items":[]}"#)
    await model.lookAtLosses()
    #expect(model.losses?.isEmpty == true)
    bench.control.falls(nil)
    await model.lookAtLosses()
    #expect(model.losses == nil)
  }
}
