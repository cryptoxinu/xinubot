import CryptoKit
import Foundation
import Installations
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
    try bench.backups(key, [older, newest])
    bench.place.save(try BackupPlace(bench.disk))
    try bench.service.secrets.keepBackupKey(key.derive())
    // The bot that is here is new, and has a database of its own.
    try bench.scratch.write("data/xinu.db", "a new bot")
    try bench.scratch.write("data/restore/incoming/put/claim.age", "")
  }

  private func word(
    by signer: P256.Signing.PrivateKey? = nil, _ change: (inout OwnerRestore) -> Void = { _ in }
  ) throws -> OwnerSigned {
    var body = OwnerRestore(
      expiresAt: bench.clock.millis() + 60_000, epoch: 1, deviceId: device,
      nonce: UUID().uuidString, step: .place, set: newest,
      fingerprint: try key.derive().fingerprint, without: 0)
    change(&body)
    let text = try canonicalJson(OwnerBody.restore(body))
    let pub = base64url(approve.publicKey.x963Representation)
    let made = try (signer ?? approve).signature(for: Data(text.utf8)).rawRepresentation
    return OwnerSigned(
      body: text, keyId: try #require(keyId(of: pub)), signature: base64url(made))
  }
  /// As the daemon asks for it. The code of the refusal; nil when there was none.
  private func ask(_ authority: OwnerSigned, without: [String] = []) async -> ErrorCode? {
    do {
      let params = try jsonValue(BackupPlaceBackParams(authority: authority, without: without))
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
    let at = try #require(SetName(set)).at.millis + 417
    try bench.control.says(
      .daemonRestoreStatus,
      """
      {"report":{"kind":"restore","setAt":\(at),"epoch":\(epoch),"ledgerCopy":"ok","remaining":[],"unresolved":[],
      "devicesRevoked":1,"olderThanPurges":0,"unconfirmed":[],"grantsSuspended":[],"automationsHeld":0,
      "accountsToSignIn":[],"settingsToSign":[]}}
      """)
  }

  @Test func theOwnersWordPutsItInPlaceAndNobodyHereIsAsked() async throws {
    let lost = [String(repeating: "a", count: 64)]
    #expect(await ask(try word { $0.without = 1 }, without: lost) == nil)
    try await started()
    let written = try #require(journal)
    #expect([written.kind, written.set, written.step] == ["restore", newest, "begun"])
    #expect(written.minEpoch == 2 && written.without == lost)
    #expect(text("xinu.db") == nil, "what was here lies aside")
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
    #expect(bench.state.now.epoch == 3 && bench.service.hasAccepted(epoch: 3))
    #expect(bench.service.ownersCopy == nil && !bench.service.mayUndoRestore)
    #expect(bench.owner.asked.withLock { $0.isEmpty })
    #expect(
      bench.control.params(.daemonRestoreSeen).isEmpty, "the owner reads the report on their device"
    )
  }

  @Test func whatTheOwnerDidNotSignForChangesNothing() async throws {
    let other = P256.Signing.PrivateKey()
    let late = bench.clock.millis()
    let digest = String(repeating: "b", count: 64)
    #expect(await ask(try word(by: other)) == .badSignature)
    #expect(await ask(try word { $0.step = .open }) == .badSignature)
    #expect(await ask(try word { $0.epoch = 2 }) == .badSignature)
    #expect(await ask(try word { $0.expiresAt = late }) == .badSignature)
    #expect(await ask(try word { $0.fingerprint = "0123456789abcdef" }) == .approvalMismatch)
    #expect(await ask(try word(), without: [digest]) == .approvalMismatch)
    #expect(await ask(try word { $0.without = 2 }, without: [digest, digest]) == .approvalMismatch)
    #expect(await ask(try word { $0.set = "20261222T033000Z-e7-s1000" }) == .notFound)
    let once = try word { $0.without = 1 }
    #expect(await ask(once) == .approvalMismatch)
    #expect(await ask(once, without: [digest]) == .badSignature, "a word counts once")
    #expect(journal == nil && starts == 0 && text("xinu.db") == "a new bot")
    #expect(bench.service.ownersCopy == nil)

    // On a Mac of the owner's the window asks them, and no signature does.
    let own = try Bench()
    let there = OwnersCopy()
    there.connect(own.parts)
    let params = BackupPlaceBackParams(authority: try word(), without: [])
    await #expect(throws: HelperFailure.self) { try await there.begin(params) }
  }

  @Test(arguments: ["set_damaged", nil] as [String?])
  func whatStopsIsGivenUpAndWhatWasHereComesBack(_ error: String?) async throws {
    #expect(await ask(try word()) == nil)
    try await started()
    try bench.scratch.write("data/xinu.db", "half of the copy")
    if let error { try notes { ($0.error, $0.step) = (error, "verified") } }
    await copy.look(isDown: error == nil)

    #expect(starts == 2 && journal == nil)
    #expect(text("xinu.db") == "a new bot")
    #expect(text("restore/incoming/put/claim.age") != nil, "the files that came are still here")
    #expect(text("restore/given-up.json")?.contains(#""error":"\#(error ?? "stopped")""#) == true)
    #expect(bench.state.now.devices[device]?.revoked == false)
    #expect(try bench.service.secrets.backupKey() == key.derive())
    #expect(bench.service.ownersCopy == nil && !bench.service.mayUndoRestore)
    #expect(bench.owner.asked.withLock { $0.isEmpty })
    // The device that signed is still one of theirs, and may sign again.
    #expect(await ask(try word()) == nil)
    try await started(3)
    #expect(journal?.set == newest)
  }

  @Test func whatNeverBeganLeavesWordWhy() async throws {
    // Everything is written down until the disk is full.
    bench.killer.after(3)
    #expect(await ask(try word()) == nil)
    try await started()
    bench.killer.after(nil)
    #expect(text("xinu.db") == "a new bot" || bench.parts.aside.isBetween)
    #expect(text("restore/given-up.json") != nil && journal == nil)
    // What was cut is finished before the daemon starts.
    #expect(bench.parts.aside.reasonNotToStart() == nil)
    #expect(text("xinu.db") == "a new bot")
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
