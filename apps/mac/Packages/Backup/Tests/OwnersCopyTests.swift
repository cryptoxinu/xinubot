import CryptoKit
import Foundation
import Installations
import SQLite3
import Testing
import XinuProtocol
import XinuSigning

@testable import Backup
@testable import HelperCore

private let newest = "20261224T033000Z-e7-s1200"
private let older = "20261223T033000Z-e7-s1100"

/// R-725: the copy that the owner of a hosted installation has sent back goes in place on their word alone.
@MainActor @Suite("hosted_restore") struct OwnersCopyTests {
  let bench: Bench
  let copy = OwnersCopy()
  let space: BackupNamespace
  let approve = P256.Signing.PrivateKey()
  let key = RecoveryKey.make()
  /// Of the operator's place, before the copy comes: what the bot that is here has sealed its own backups with.
  let ownKey = RecoveryKey.make()
  let session = "0123456789abcdef"
  let device = "dev_01JZ0000000000000000000001"

  init() throws {
    let record = HostedRecord(
      generation: 1, accountUUID: UUID().uuidString, uid: 21_001, account: "xinuhosted1",
      volumeUUID: UUID().uuidString, dataRoot: "/x", releaseDir: "/y", operatorName: "Kim",
      limits: .init(diskGB: 30, peakMB: 3500, runs: 2), nightlyHour: 4)
    bench = try Bench(installation: ThisInstallation(record))
    bench.clock.advance(1)
    copy.connect(bench.parts)
    space = BackupNamespace(memory: bench.place, data: bench.data, back: copy)
    let (id, pub) = (device, base64url(approve.publicKey.x963Representation))
    let name = try #require(keyId(of: pub))
    try bench.state.change { state in
      state.epoch = 1
      state.devices[id] = .init(name: "a", kind: "phone", signPub: "p")
      state.keys[name] = .init(deviceId: id, pub: pub, state: .active, way: .host)
    }
    bench.place.save(try BackupPlace(bench.disk))
    try bench.service.secrets.keepBackupKey(ownKey.derive())
    try bench.service.secrets.keepIncomingKey(key.derive())
    // The copy lies whole in the folder of its session. The place of the backups knows nothing of it.
    try bench.backups(key, [newest], in: "data/restore/incoming/\(session)/copy")
    // The bot that is here is new, and has a database of its own.
    try database("INSERT INTO meta VALUES ('never_used', '1');")
  }

  private var file: URL { bench.data.appending(path: "xinu.db") }
  private func database(_ rows: String) throws {
    var handle: OpaquePointer?
    defer { sqlite3_close_v2(handle) }
    #expect(sqlite3_open(file.path, &handle) == SQLITE_OK)
    let sql = """
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS owner_state (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS messages (id TEXT, source TEXT);
      CREATE TABLE IF NOT EXISTS devices (id TEXT); CREATE TABLE IF NOT EXISTS accounts (id TEXT);
      INSERT INTO devices VALUES ('\(device)');
      \(rows)
      """
    #expect(sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK)
  }
  private var bytes: Data? { try? Data(contentsOf: file) }

  private func word(
    by signer: P256.Signing.PrivateKey? = nil, _ change: (inout OwnerRestore) -> Void = { _ in }
  ) throws -> OwnerSigned {
    var body = OwnerRestore(
      expiresAt: bench.clock.millis() + 60_000, epoch: 1, deviceId: device,
      nonce: UUID().uuidString, step: .place, set: newest,
      fingerprint: try key.derive().fingerprint, without: 0,
      manifestSha256: sha256Hex("sealed"), missingSha256: sha256Hex(""))
    change(&body)
    let text = try canonicalJson(OwnerBody.restore(body))
    let pub = base64url(approve.publicKey.x963Representation)
    let made = try (signer ?? approve).signature(for: Data(text.utf8)).rawRepresentation
    return OwnerSigned(
      body: text, keyId: try #require(keyId(of: pub)), signature: base64url(made))
  }
  /// As the daemon asks for it. The code of the refusal; nil when there was none.
  private func ask(
    _ authority: OwnerSigned, without: [String] = [], in named: String? = nil
  ) async -> ErrorCode? {
    do {
      let params = try jsonValue(
        BackupPlaceBackParams(authority: authority, session: named ?? session, without: without))
      _ = try await space.handle(.backupPlaceBack, params)
      return nil
    } catch { return (error as? HelperFailure)?.code ?? .toolFailed }
  }
  private var journal: RestoreJournal? {
    if case .underWay(let journal) = bench.parts.files.look() { journal } else { nil }
  }
  private var starts: Int { bench.control.now.withLock { $0.starts } }
  /// It goes on after the daemon has its answer.
  private func started(_ times: Int = 1) async throws {
    for _ in 0..<2000 where starts < times { try await Task.sleep(for: .milliseconds(2)) }
    #expect(starts == times)
  }
  private func notes(_ change: (inout RestoreJournal) -> Void) throws {
    var one = try #require(journal)
    change(&one)
    try bench.parts.files.write(one)
  }
  private func text(_ path: String) -> String? {
    try? String(contentsOf: bench.data.appending(path: path), encoding: .utf8)
  }
  private func reports(_ epoch: Int, of set: String = newest) throws {
    // Another backup can be of the same second.
    let at = try #require(SetName(newest)).at.millis + 417
    try bench.control.says(
      .daemonRestoreStatus,
      """
      {"report":{"kind":"restore","set":"\(set)","setAt":\(at),"epoch":\(epoch),"ledgerCopy":"ok","remaining":[],"unresolved":[],
      "devicesRevoked":1,"olderThanPurges":0,"unconfirmed":[],"grantsSuspended":[],"automationsHeld":0,
      "accountsToSignIn":[],"settingsToSign":[]}}
      """)
  }

  @Test func theOwnersWordPutsItInPlaceAndNobodyHereIsAsked() async throws {
    let lost = [String(repeating: "a", count: 64)]
    let authority = try word {
      $0.without = 1
      $0.missingSha256 = sha256Hex(lost[0])
    }
    #expect(await ask(authority, without: lost) == nil)
    try await started()
    let written = try #require(journal)
    #expect([written.kind, written.set, written.step] == ["restore", newest, "begun"])
    #expect(written.minEpoch == 2 && written.without == lost)
    #expect(written.session == session, "the daemon takes it from there")
    #expect(bytes == nil, "what was here lies aside")
    // The key goes in force with the same switch, and the place of the backups stays the operator's choice.
    #expect(try bench.service.secrets.backupKey() == key.derive())
    #expect(try bench.service.secrets.incomingKey() == nil)
    #expect(bench.scratch.files("disk").isEmpty)
    #expect(bench.state.now.devices[device]?.revoked == true)
    #expect(bench.service.ownersCopy?.set == newest)
    #expect(await ask(try word()) == .conflict, "one at a time")

    // It works on it, and is left alone.
    await copy.look(isDown: false)
    #expect(journal == written && starts == 1)

    try notes { $0.step = "replayed" }
    await copy.look(isDown: false)
    #expect(bench.service.ownersCopy != nil, "the daemon does not say it yet")
    try reports(3)
    await copy.look(isDown: false)
    #expect(bench.state.now.epoch == 3)
    #expect(
      bench.service.acceptedRestore == nil, "a Resume here must not say that the owner has read it")
    let flow = RestoreFlow(bench.parts)
    await flow.look()
    #expect(flow.stage == .none, "and the one who sits here is not asked to")
    #expect(bench.service.ownersCopy == nil && !bench.service.mayUndoRestore)
    #expect(bench.owner.asked.withLock { $0.isEmpty })
    #expect(
      bench.control.params(.daemonRestoreSeen).isEmpty, "the owner reads the report on their device"
    )
  }

  /// What came after the daemon had looked is found once nothing writes any more.
  @Test(arguments: [
    "DELETE FROM meta;", "INSERT INTO messages VALUES ('m', 'owner');",
    "INSERT INTO owner_state VALUES ('roster');",
  ])
  func aBotThatIsInUseIsNeverReplaced(_ use: String) async throws {
    try database(use)
    let (was, items) = (bytes, bench.vault.items.withLock { $0 })
    #expect(await ask(try word()) == nil)
    try await started()
    #expect(journal == nil && bytes == was && !bench.parts.aside.isBetween)
    #expect(bench.vault.items.withLock { $0 } == items)
    #expect(text("restore/given-up.json")?.contains(#""error":"data_present""#) == true)
    #expect(bench.service.ownersCopy == nil)
  }

  /// The one who runs this Mac holds the working key of the backups, and restores nothing with it.
  @Test func theWindowOfThisMacRestoresNothing() async throws {
    try bench.backups(ownKey, [older])
    let flow = RestoreFlow(bench.parts)
    await flow.open(bench.disk)
    #expect(flow.stage == .none && !flow.isOwnMac)
    let service = bench.service
    await #expect(throws: HelperFailure.self) { try await service.confirmRestore(of: .now) }
    await #expect(throws: HelperFailure.self) {
      try await service.confirmRestore(of: .now, without: 1)
    }
    await #expect(throws: HelperFailure.self) { try await service.acceptRestore(epoch: 9) }
    #expect(bench.owner.asked.withLock { $0.isEmpty })
  }

  @Test func whatTheOwnerDidNotSignForChangesNothing() async throws {
    let was = bytes
    let other = P256.Signing.PrivateKey()
    let late = bench.clock.millis()
    let digest = String(repeating: "b", count: 64)
    #expect(await ask(try word(by: other)) == .badSignature)
    #expect(await ask(try word { $0.step = .open }) == .badSignature)
    #expect(await ask(try word { $0.epoch = 2 }) == .badSignature)
    #expect(await ask(try word { $0.expiresAt = late }) == .badSignature)
    #expect(await ask(try word { $0.fingerprint = "0123456789abcdef" }) == .approvalMismatch)
    #expect(await ask(try word(), without: [digest]) == .approvalMismatch)
    let changed = try word {
      $0.without = 1
      $0.missingSha256 = sha256Hex(String(repeating: "a", count: 64))
    }
    #expect(await ask(changed, without: [digest]) == .approvalMismatch)
    #expect(await ask(try word { $0.manifestSha256 = sha256Hex("another") }) == .approvalMismatch)
    #expect(await ask(try word { $0.without = 2 }, without: [digest, digest]) == .approvalMismatch)
    #expect(await ask(try word { $0.set = "20261222T033000Z-e7-s1000" }) == .notFound)
    #expect(await ask(try word(), in: "fedcba9876543210") == .notFound)
    #expect(await ask(try word(), in: "../../../disk") == .invalidArgument)
    let once = try word { $0.without = 1 }
    #expect(await ask(once) == .approvalMismatch)
    #expect(await ask(once, without: [digest]) == .badSignature, "a word counts once")
    #expect(journal == nil && starts == 0 && bytes == was)
    #expect(bench.service.ownersCopy == nil)

    // On a Mac of the owner's the window asks them, and no signature does.
    let own = try Bench()
    let there = OwnersCopy()
    there.connect(own.parts)
    let params = BackupPlaceBackParams(
      authority: try word(), session: session, without: [])
    await #expect(throws: HelperFailure.self) { try await there.begin(params) }
  }

  /// The clock was right when the copy was opened, and was set back before it goes in place.
  @Test func aClockThatWasSetBackIsNamed() async throws {
    let was = bytes
    let at = try #require(SetName(newest)).at
    bench.clock.set(forward: at.timeIntervalSince(bench.clock.now()) - 60)
    let params = BackupPlaceBackParams(authority: try word(), session: session, without: [])
    let refused = await #expect(throws: HelperFailure.self) { try await copy.begin(params) }
    #expect(refused?.code == .conflict)
    #expect(refused?.details?["reason"] == .string("clock_wrong"))
    #expect(journal == nil && starts == 0 && bytes == was)
    #expect(bench.service.ownersCopy == nil)
    // Set right again, it goes in place.
    bench.clock.set(forward: 120)
    #expect(await ask(try word()) == nil)
    try await started()
    #expect(journal?.set == newest)
  }

  @Test(arguments: ["set_damaged", nil] as [String?])
  func whatStopsIsGivenUpAndWhatWasHereComesBack(_ error: String?) async throws {
    let (was, items) = (bytes, bench.vault.items.withLock { $0 })
    #expect(await ask(try word()) == nil)
    try await started()
    try bench.scratch.write("data/xinu.db", "half of the copy")
    if let error { try notes { ($0.error, $0.step) = (error, "verified") } }
    await copy.look(isDown: error == nil)

    #expect(starts == 2 && journal == nil)
    #expect(bytes == was)
    #expect(
      text("restore/incoming/\(session)/copy/format.json") != nil, "what came is still here")
    #expect(text("restore/given-up.json")?.contains(#""error":"\#(error ?? "stopped")""#) == true)
    #expect(bench.state.now.devices[device]?.revoked == false)
    #expect(bench.vault.items.withLock { $0 } == items, "both keys are where they were")
    #expect(bench.service.ownersCopy == nil && !bench.service.mayUndoRestore)
    #expect(bench.owner.asked.withLock { $0.isEmpty })
    // The device that signed is still one of theirs, and may sign again.
    #expect(await ask(try word()) == nil)
    try await started(3)
    #expect(journal?.set == newest)
  }

  /// The staging folder is already empty. This uses the Host switch and its real files on a small APFS image.
  @Test func hostedSwitchOnAFullDisk() async throws {
    let disk = try TestDisk(in: bench.scratch)
    defer { disk.eject() }
    let data = disk.volume.appending(path: "data", directoryHint: .isDirectory)
    try FileManager.default.copyItem(at: bench.data, to: data)
    let parts = BackupParts(
      service: bench.service, memory: bench.place, control: bench.control,
      clock: bench.clock, data: data)
    copy.connect(parts)
    let was = try #require(bytes)
    try await copy.begin(BackupPlaceBackParams(authority: word(), session: session, without: []))
    try await started()
    guard case .underWay(var note) = parts.files.look() else {
      Issue.record("the switch did not begin")
      return
    }
    #expect(note.session == session)
    #expect(try bench.service.secrets.backupKey() == key.derive())
    let db = data.appending(path: "xinu.db")
    try Data("half".utf8).write(to: db)
    note.error = "disk_low"
    note.step = "verified"
    try parts.files.write(note)
    // Nothing in staging can be freed. Fill the image down to the last allocation block.
    for size in [1 << 20, 1 << 16, 1 << 12] {
      for n in 0..<64 {
        let piece = disk.volume.appending(path: "fill-\(size)-\(n)")
        do { try Data(repeating: 7, count: size).write(to: piece) } catch CocoaError
          .fileWriteOutOfSpace
        { break }
      }
    }
    #expect(throws: (any Error).self) { try parts.files.leaveWord("disk_low") }
    await copy.look(isDown: true)
    #expect(parts.files.look() == .none && bench.service.ownersCopy == nil)
    #expect((try? Data(contentsOf: db)) == was)
    #expect(try bench.service.secrets.backupKey() == ownKey.derive())
    #expect(try bench.service.secrets.incomingKey() == key.derive())
    #expect(bench.state.now.devices[device]?.revoked == false)
    #expect(bench.owner.asked.withLock { $0.isEmpty })
  }

  /// A full disk takes no word. What was here comes back all the same.
  @Test func theWayBackDoesNotWaitForTheWord() async throws {
    let was = bytes
    #expect(await ask(try word()) == nil)
    try await started()
    try notes { $0.error = "disk_low" }
    let flow = RestoreFlow(bench.parts)
    await flow.look()
    guard case .stopped(let stop) = flow.stage else {
      Issue.record("the restore should be stopped")
      return
    }
    #expect(!stop.mayLeave)
    await flow.giveUp()
    #expect(journal != nil && bench.owner.asked.withLock { $0.isEmpty })
    // A folder of this name takes no file.
    try bench.scratch.write("data/restore/given-up.json/full", "")
    await copy.look(isDown: false)
    #expect(journal == nil && bytes == was && bench.service.ownersCopy == nil)
  }

  @Test func whatNeverBeganLeavesWordWhy() async throws {
    let was = bytes
    // Everything is written down until the disk is full.
    bench.killer.after(3)
    #expect(await ask(try word()) == nil)
    try await started()
    bench.killer.after(nil)
    #expect(bytes == was || bench.parts.aside.isBetween)
    #expect(text("restore/given-up.json") != nil && journal == nil)
    // What was cut is finished before the daemon starts.
    #expect(bench.parts.aside.reasonNotToStart() == nil)
    #expect(bytes == was)
    try bench.control.says(.daemonRestoreStatus, "{}")
    await copy.look(isDown: false)
    #expect(bench.service.ownersCopy == nil)
  }

  @Test func theReportOfAnotherCopyCountsForNothing() async throws {
    try bench.service.note(ownersCopy: .init(set: newest))
    try reports(9, of: older)
    await copy.look(isDown: false)
    #expect(bench.state.now.epoch == 1 && bench.service.ownersCopy == nil)
    #expect(throws: HelperFailure.self) { try bench.service.countFromOwnersCopy(epoch: 9) }
  }
}
