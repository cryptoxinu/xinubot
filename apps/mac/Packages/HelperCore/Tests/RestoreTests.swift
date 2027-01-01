import Foundation
import HelperTestSupport
import Installations
import Testing
import XinuProtocol

@testable import HelperCore

/// What a restore does to the part of this Mac that no backup holds: its Keychain and the state of the helper.
@Suite("restore-host") struct RestoreHostTests {
  private let host: TestHost
  private let bundle = KeyBundle(
    ageIdentity: "canary-age", macKey: "canary-mac", fingerprint: "ab12", vaultPoint: "point",
    exportPub: "age1export")
  private let bell = AlarmDevice(token: "abcd", environment: "production", topic: "app")
  init() throws { host = try TestHost() }

  private var names: [String] { host.vault.items.withLock { $0.keys.sorted() } }

  @Test func everythingOfTheEarlierHostEnds() throws {
    let phone = TestDevice("1")
    try host.add(phone)
    try host.state.change {
      $0.pendingRevocations = [phone.id]
      ($0.alarmDevices, $0.alarmRung) = ([bell], true)
    }
    let old = try host.ownPub
    let written = [
      "provider.a", "connector.a", "mcp.a", "hook.a", "site.a.b", "errands.key", "link.host",
      "host.sign",
    ]
    for name in written {
      try host.vault.write(name, Data("x".utf8))
    }
    #expect(host.service.knowsDevices)
    #expect(try host.service.prepareRestore(bundle) == 8)
    let now = host.state.now
    #expect(now.devices[phone.id]?.revoked == true)
    #expect(now.keys[phone.approveId]?.state == .retired)
    #expect(now.pendingRevocations == nil)
    #expect(now.alarmDevices == nil && now.alarmRung == nil, "no phone of the earlier host rings")
    #expect(now.switches.contains("backup"))
    // The epoch is not that of the restore before the owner has read what it changed.
    #expect(now.epoch == 7)
    #expect(
      names.filter { !$0.hasPrefix("before.") }
        == [
          "backup.key", "errands.key", "host.sign", "provider.a", "site.a.b", "vault.recovery_pub",
        ])
    #expect(!names.contains("before.host.sign"), "it never leaves this Mac, so it only stays")
    #expect(try host.ownPub != old)
    // The daemon has no name for what lies aside.
    for name in names where name.hasPrefix("before.") { #expect(SecretName(name) == nil) }
  }

  @Test func restoreKeepsTheInstallationAndItsApprovedBuild() throws {
    try host.state.change {
      $0.binding = Binding(generation: 1, volumeUUID: UUID().uuidString)
      $0.agreed = .init(version: "1.1.0", digest: String(repeating: "a", count: 64))
    }
    let before = host.state.now
    _ = try host.service.prepareRestore(bundle)
    #expect(host.state.now.binding == before.binding)
    #expect(host.state.now.agreed == before.agreed)
    try host.service.undoRestore()
    #expect(host.state.now.binding == before.binding)
    #expect(host.state.now.agreed == before.agreed)
  }

  /// BR-3: given up, this Mac is what it was, to the last item.
  @Test func givenUpItIsTheMacFromBefore() async throws {
    let phone = TestDevice("1")
    try host.add(phone)
    let earlier = KeyBundle(
      ageIdentity: "a", macKey: "b", fingerprint: "c", vaultPoint: "earlier")
    try host.secrets.keepBackupKey(earlier)
    for name in ["provider.a", "connector.a", "mcp.a", "hook.a", "host.sign", "backup.incoming"] {
      try host.vault.write(name, Data(name.utf8))
    }
    try host.state.change {
      $0.returnsUntil = 5
      ($0.alarmDevices, $0.alarmRung) = ([bell], true)
    }
    let (own, items, state) = (try host.ownPub, host.vault.items.withLock { $0 }, host.state.now)
    _ = try host.service.prepareRestore(bundle)
    #expect(try host.secrets.backupKey() == bundle)
    #expect(!names.contains("backup.incoming"), "it is in force now, and lies nowhere else")
    try host.vault.write("hook.new", Data("of the restored one".utf8))
    try host.service.undoRestore()
    #expect(host.vault.items.withLock { $0 } == items)
    #expect(try host.ownPub == own)
    #expect(host.state.now == state)
    // Twice does nothing more.
    try host.service.undoRestore()
    #expect(host.state.now == state)
  }

  /// What is sealed after the restore is never for the devices of the vault that was here, and that vault comes back whole.
  @Test func aVaultThatWasHereGoesAsideAndComesBack() throws {
    let own = ["vault.owner_pub", "vault.installation", "vault.host", "vault.recovery_pub"]
    for name in own + ["vault.guesses"] { try host.vault.write(name, Data(name.utf8)) }
    let items = host.vault.items.withLock { $0 }
    _ = try host.service.prepareRestore(bundle)
    #expect(own.allSatisfy { names.contains("before.\($0)") })
    #expect(!names.contains("vault.owner_pub"))
    // They open what lies in the backup, when it is of this Mac.
    #expect(names.contains("vault.host") && names.contains("vault.installation"))
    // The restored vault has another name, and its owner's key.
    try host.vault.write("vault.installation", Data("of the backup".utf8))
    try host.vault.write("vault.owner_pub", Data("of the backup".utf8))
    // This Mac counts on: an undo gives nobody more guesses.
    try host.vault.write("vault.guesses", Data("more".utf8))
    try host.service.undoRestore()
    var after = host.vault.items.withLock { $0 }
    #expect(after["vault.guesses"] == Data("more".utf8))
    after["vault.guesses"] = items["vault.guesses"]
    #expect(after.filter { $0.key != "daemon.identity" } == items)
  }

  /// R-541: it waits for the owner's word on its device, through each start of this app. A restore ends it with the
  /// device, and one that is given up brings it back.
  @Test func whatWaitsForTheOwnersWordIsNoLeftoverOfARestore() throws {
    try host.secrets.putAside("provider.a", .string("from a phone in question"), by: "dev_new")
    let items = host.vault.items.withLock { $0 }
    try host.service.tidyKeys()
    #expect(host.vault.items.withLock { $0 } == items)
    _ = try host.service.prepareRestore(bundle)
    #expect(!names.contains("aside.dev_new"))
    try host.secrets.releaseAside(of: "dev_new")
    #expect(!names.contains("provider.a"), "nobody says yes to it any more")
    try host.service.undoRestore()
    try host.secrets.releaseAside(of: "dev_new")
    #expect(try host.secrets.get("provider.a") == "from a phone in question")
  }

  /// A lane that adds something to the state of the helper says here whether it is of the Mac that was here, and then adds
  /// it to `HelperState.Aside`, or has nothing to do with a restore.
  @Test func eachPartOfTheStateIsSaid() {
    func parts(_ of: Any) -> Set<String> {
      Set(Mirror(reflecting: of).children.compactMap(\.label))
    }
    let aside = parts(
      HelperState.Aside(
        devices: [:], keys: [:], switches: [], pendingRevocations: nil,
        alarmDevices: nil, alarmRung: nil))
    let stays: Set = [
      "epoch", "used", "grantUses", "revokedGrants", "membershipEnds", "administrators", "lastGood",
      "bootTime", "policyRules", "closedOnes", "acceptedRestore", "aside", "isolated", "freeRelay",
      // A text that has left has left, also for older data, and what proved the way is this Mac's own macOS.
      "textsSent", "textsProvenOn",
      // The same holds for the count of the signed orders: put back, it would let a spent order send once more.
      "textWork",
      // Set aside, an "Always" that was signed before could be told once more after a "Never".
      "vaultChosen",
      // The owner chose them in the window of this Mac, on this volume, and sees them there.
      "chosenFolders",
      "lossPagePrinted",
      // The hosted installation, its approved build and the owner's incoming copy stay with this Mac.
      "binding", "agreed", "ownersCopy",
    ]
    #expect(parts(HelperState()) == aside.union(stays))
    #expect(aside.isDisjoint(with: stays))
  }

  /// BR-19: the vault never holds the key of one paper beside the point of another.
  @Test func aKeyIsKeptWholeOrNotAtAll() throws {
    try host.secrets.keepBackupKey(bundle)
    let items = host.vault.items.withLock { $0 }
    let next = KeyBundle(ageIdentity: "x", macKey: "y", fingerprint: "z", vaultPoint: "next")
    host.vault.refuses.withLock { $0 = "vault.recovery_pub" }
    #expect(throws: (any Error).self) { try host.secrets.keepBackupKey(next) }
    #expect(host.vault.items.withLock { $0 } == items)
    // A crash between the two is mended at the next start.
    host.vault.refuses.withLock { $0 = nil }
    try host.vault.write("backup.key", JSONEncoder().encode(next))
    try host.service.tidyKeys()
    #expect(try host.vault.read("vault.recovery_pub") == Data("next".utf8))
  }

  @Test func theReportIsAcceptedByTheOwnerAlone() async throws {
    try host.add(TestDevice("1"))
    try host.vault.write("connector.a", Data("x".utf8))
    let until = host.clock.millis() + 60_000
    try host.state.change { $0.returnsUntil = until }
    _ = try host.service.prepareRestore(bundle)
    #expect(names.contains("before.connector.a"))
    // Nor does a way back that was signed before it speak for its epoch.
    host.service.noteEpoch(9)
    host.prompts.says { false }
    #expect(try await !host.service.acceptRestore(epoch: 9))
    #expect(host.state.now.epoch == 7 && !host.service.hasAccepted(epoch: 9))
    host.prompts.says { true }
    #expect(try await host.service.acceptRestore(epoch: 9))
    #expect(host.state.now.epoch == 9 && host.service.hasAccepted(epoch: 9))
    // What lay aside for a way back goes with the word.
    #expect(host.state.now.aside == nil && !names.contains { $0.hasPrefix("before.") })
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
    try secrets.keepBackupKey(bundle)
    #expect(try secrets.backupKey() == bundle)
    #expect(code { try secrets.put("backup.key", .string("x")) } == .policyBlocked)
    #expect(try secrets.backupKey() == bundle)
    #expect(!"\(bundle) \(String(reflecting: bundle))".contains("canary"))
    var shown = ""
    dump(bundle, to: &shown)
    #expect(!shown.contains("canary"))
  }
}
