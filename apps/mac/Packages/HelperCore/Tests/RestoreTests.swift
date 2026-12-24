import Foundation
import HelperTestSupport
import Testing

@testable import HelperCore

/// What a restore does to the part of this Mac that no backup holds: its Keychain and the state of the helper.
@Suite("restore-host") struct RestoreHostTests {
  private let host: TestHost
  private let bundle = KeyBundle(
    ageIdentity: "canary-age", macKey: "canary-mac", fingerprint: "ab12")
  init() throws { host = try TestHost() }

  private var names: [String] { host.vault.items.withLock { $0.keys.sorted() } }

  @Test func everythingOfTheEarlierHostEnds() throws {
    let phone = TestDevice("1")
    try host.add(phone)
    try host.state.change { $0.pendingRevocations = [phone.id] }
    let old = try host.ownPub
    for name in ["provider.a", "connector.a", "mcp.a", "hook.a", "vault.acc1"] {
      try host.vault.write(name, Data("x".utf8))
    }
    #expect(host.service.knowsDevices)
    #expect(try host.service.prepareRestore(bundle, vaultPoint: "point") == 8)
    let now = host.state.now
    #expect(now.devices[phone.id]?.revoked == true)
    #expect(now.keys[phone.approveId]?.state == .retired)
    #expect(now.pendingRevocations == nil)
    #expect(now.switches.contains("backup"))
    // The epoch is not that of the restore before the owner has read what it changed.
    #expect(now.epoch == 7)
    #expect(names == ["backup.key", "provider.a", "vault.acc1", "vault.recovery_pub"])
    #expect(try host.service.prepareRestore(bundle, vaultPoint: "point") == 8)
    #expect(try host.ownPub != old)
  }

  @Test func theReportIsAcceptedByTheOwnerAlone() async throws {
    try host.add(TestDevice("1"))
    host.prompts.says { false }
    #expect(try await !host.service.acceptRestore(epoch: 9))
    #expect(host.state.now.epoch == 7 && !host.service.hasAccepted(epoch: 9))
    host.prompts.says { true }
    #expect(try await host.service.acceptRestore(epoch: 9))
    #expect(host.state.now.epoch == 9 && host.service.hasAccepted(epoch: 9))
    #expect(host.prompts.asked.withLock { $0.count } == 2)
    // An older report asks nobody.
    #expect(await lateCode { try await host.service.acceptRestore(epoch: 8) } == .staleEpoch)
    #expect(host.prompts.asked.withLock { $0.count } == 2)
  }

  /// The daemon reads the key, and neither sets it nor deletes it.
  @Test func theKeyOfTheBackupsComesFromTheOwnersPaperAlone() throws {
    let secrets = host.secrets
    #expect(try secrets.backupKey() == nil)
    #expect(code { try secrets.put("backup.key", .string("x")) } == .policyBlocked)
    try secrets.keepBackupKey(bundle, vaultPoint: "point")
    #expect(try secrets.backupKey() == bundle)
    #expect(code { try secrets.put("backup.key", .string("x")) } == .policyBlocked)
    #expect(try secrets.backupKey() == bundle)
    #expect(!"\(bundle) \(String(reflecting: bundle))".contains("canary"))
    var shown = ""
    dump(bundle, to: &shown)
    #expect(!shown.contains("canary"))
  }
}
