import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore
import XinuVerify

@testable import XinuSync

/// One phone whose disk outlives the app.
@MainActor
struct Phone {
  let vault: SoftwareVault
  let identities: MemoryIdentityStore
  let mirror: BreakingVault
  let hosts: Hosts
  /// Ends the app before one of its next writes.
  let end = End()
  let notifier = TestNotifier()
  let session = TestSession()
  /// How far the time has gone on by itself.
  let slept: Slept
  let home: HomeWatch?
  let client: Client

  init(_ macs: [FakeDaemon], folder: URL, home: HomeWatch? = nil) {
    self.init(
      SoftwareVault(), MemoryIdentityStore(), BreakingVault(folder: folder),
      .init(Dictionary(uniqueKeysWithValues: macs.map { ($0.host, $0) })), Slept(), home)
  }

  private init(
    _ vault: SoftwareVault, _ identities: MemoryIdentityStore, _ mirror: BreakingVault,
    _ hosts: Hosts, _ slept: Slept, _ home: HomeWatch?
  ) {
    (self.vault, self.identities, self.mirror, self.hosts) = (vault, identities, mirror, hosts)
    (self.slept, self.home) = (slept, home)
    client = Opened.note(
      Client(
        platform: Platform(
          keys: EndingKeys(inner: vault, end: end), mirror: EndingMirror(inner: mirror, end: end),
          notifier: notifier, links: TestLinks(), session: session, home: home),
        identities: EndingIdentities(inner: identities, end: end),
        transport: { place, _ in
          guard case .name(let host) = place else { return nil }
          return hosts.withLock { $0[host]?.transport }
        },
        clock: QuickClock(), now: { slept.date }))
  }

  /// The app was ended and starts again.
  func relaunched() -> Phone { Phone(vault, identities, mirror, hosts, slept, home) }

  var identity: Identity? { try? identities.identity() }

  func pair(_ reason: PairingReason, _ mac: FakeDaemon) async throws -> Workspace {
    client.beginPairing(reason)
    let pairing = try #require(client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    try #require(pairing.step == .done)
    let workspace = try opened(client)
    try await eventually("live") { workspace.link.isLive }
    return workspace
  }
}

/// The time of the phone.
final class Slept: Sendable {
  private let seconds = Mutex(0.0)
  var date: Date { Date().addingTimeInterval(seconds.withLock { $0 }) }
  func set(_ new: Double) { seconds.withLock { $0 = new } }
}

/// Which Mac answers under which name.
final class Hosts: Sendable {
  private let macs: Mutex<[String: FakeDaemon]>
  init(_ macs: [String: FakeDaemon]) { self.macs = Mutex(macs) }
  func withLock<T: Sendable>(_ work: (inout [String: FakeDaemon]) -> T) -> T {
    macs.withLock { work(&$0) }
  }
}

/// A folder that cannot always be removed.
final class BreakingVault: MirrorVault {
  let breaks = Mutex(false)
  private let inner: FolderVault
  init(folder: URL) { inner = FolderVault(folder: folder) }
  var persistent: Bool { true }
  func open(_ pairing: PairingId) -> StoreLocation { inner.open(pairing) }
  func move(_ pairing: PairingId, to other: PairingId) throws {
    try inner.move(pairing, to: other)
  }
  func lock() {}
  func destroy() throws {
    if breaks.withLock({ $0 }) { throw CocoaError(.fileWriteNoPermission) }
    try inner.destroy()
  }
}

/// Something else happens while a store is being opened, once.
final class BusyVault: MirrorVault {
  let whileOpening = Mutex<(@MainActor @Sendable () async -> Void)?>(nil)
  private let locks = Mutex(0)
  private let inner: FolderVault
  init(folder: URL) { inner = FolderVault(folder: folder) }
  /// So often what was open was closed again.
  var locked: Int { locks.withLock { $0 } }
  var persistent: Bool { true }
  func open(_ pairing: PairingId) -> StoreLocation {
    let next = whileOpening.withLock { work in
      defer { work = nil }
      return work
    }
    // The opening waits for the store right after this, and then it is the turn of this one.
    if let next { Task { @MainActor in await next() } }
    return inner.open(pairing)
  }
  func move(_ pairing: PairingId, to other: PairingId) throws {
    try inner.move(pairing, to: other)
  }
  func lock() { locks.withLock { $0 += 1 } }
  func destroy() throws { try inner.destroy() }
}

/// After so many writes the process is gone, and nothing it still tries reaches the disk.
final class End: Sendable {
  private struct Gone: Error {}
  private let left = Mutex<Int?>(nil)
  private let names = Mutex<[String]>([])
  /// The writes in their order.
  var log: [String] { names.withLock { $0 } }
  /// The same without what only writes the present step anew: a workspace keeps what it knows of the Mac in the record of
  /// the pairing, and may do so at any moment until the next one is there. `standing`: the step from before.
  func steps(after standing: String) -> [String] {
    var standing = standing
    return log.filter { name in
      guard ["paired", "refreshing", "moving"].contains(name) else { return true }
      defer { standing = name }
      return name != standing
    }
  }
  func forget() { names.withLock { $0 = [] } }
  func after(_ steps: Int) { left.withLock { $0 = steps } }
  var came: Bool { left.withLock { $0.map { $0 < 0 } ?? false } }
  func step(_ name: String) throws {
    names.withLock { $0.append(name) }
    try left.withLock {
      guard let steps = $0 else { return }
      $0 = steps - 1
      if steps <= 0 { throw Gone() }
    }
  }
}

struct EndingKeys: KeyVault {
  let inner: SoftwareVault
  let end: End
  var biometry: Biometry { inner.biometry }
  var approvalKeyKind: String { inner.approvalKeyKind }
  func makeDeviceKey(_ ref: KeyRef) throws -> any DeviceSigner {
    try end.step("device key")
    return inner.makeDeviceKey(ref)
  }
  func pushKey(_ ref: KeyRef) -> (any PushKey)? { inner.pushKey(ref) }
  func makePushKey(_ ref: KeyRef) -> any PushKey { inner.makePushKey(ref) }
  func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner {
    try end.step("approval key")
    return try inner.makeApprovalKey(ref)
  }
  func makeLinkKey(_ ref: KeyRef) throws -> String {
    try end.step("link key")
    return try inner.makeLinkKey(ref)
  }
  func linkSecret(_ ref: KeyRef) -> Data? { inner.linkSecret(ref) }
  func continuitySecret(_ ref: KeyRef) -> Data { inner.continuitySecret(ref) }
  func carry(from: KeyRef, to: KeyRef) throws {
    try end.step("device key stays")
    try inner.carry(from: from, to: to)
  }
  func give(_ from: KeyRef, to: KeyRef) throws {
    try end.step("keys get their name")
    try inner.give(from, to: to)
  }
  func signers(_ ref: KeyRef) throws -> (
    device: any DeviceSigner, approval: (any ApprovalSigner)?
  ) { try inner.signers(ref) }
  func vaultKey(_ ref: KeyRef) throws -> String { try inner.vaultKey(ref) }
  func ask(_ ref: KeyRef, for use: GestureUse, reason: String) async throws -> any OwnerGesture {
    try await inner.ask(ref, for: use, reason: reason)
  }
  func look(_ ref: KeyRef, reason: String) async throws -> any KeptLook {
    try await inner.look(ref, reason: reason)
  }
  func approvalState(_ ref: KeyRef) -> ApprovalKeyState { inner.approvalState(ref) }
  func approvalKeyId(_ ref: KeyRef) -> String? { inner.approvalKeyId(ref) }
  func destroyApproval(_ ref: KeyRef) throws {
    try end.step("the approval key goes")
    inner.destroyApproval(ref)
  }
  func destroy(_ ref: KeyRef) throws {
    try end.step("these keys go")
    inner.destroy(ref)
  }
  func destroy(allBut kept: [KeyRef]) throws {
    try end.step("other keys go")
    inner.destroy(allBut: kept)
  }
}

struct EndingIdentities: IdentityStore {
  let inner: MemoryIdentityStore
  let end: End
  func load() -> PairingRecord? { inner.load() }
  func save(_ record: PairingRecord) throws {
    try end.step(record.step)
    inner.save(record)
  }
  func clear() throws {
    try end.step("nothing")
    inner.clear()
  }
}

struct EndingMirror: MirrorVault {
  let inner: BreakingVault
  let end: End
  var persistent: Bool { true }
  func open(_ pairing: PairingId) throws -> StoreLocation {
    try end.step("store")
    return inner.open(pairing)
  }
  func move(_ pairing: PairingId, to other: PairingId) throws {
    try end.step("store moves")
    try inner.move(pairing, to: other)
  }
  func lock() {}
  func destroy() throws {
    try end.step("stores go")
    try inner.destroy()
  }
}

extension PairingRecord {
  var step: String {
    switch self {
    case .unpaired: "unpaired"
    case .paired: "paired"
    case .refreshing: "refreshing"
    case .moving: "moving"
    case .wiping: "wiping"
    }
  }
}
