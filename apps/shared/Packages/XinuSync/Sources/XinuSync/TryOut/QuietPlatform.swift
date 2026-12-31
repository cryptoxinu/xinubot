import Foundation
import Synchronization
import XinuPlatform
import XinuSecurity
import XinuSigning

extension Platform {
  /// What a try-out gets of this device (R-569). It is asked as this device, and nothing that it says reaches the keys,
  /// the notices, the disk or another app.
  var forTryOut: Platform {
    Platform(
      keys: RequestKeysOnly(real: keys), mirror: MemoryVault(persistent: true),
      notifier: NoNotices(), links: PagesOnly(real: links), session: session)
  }
}

extension Identity {
  /// The same device in a try-out. What it knows of its Mac stays with the real pairing.
  var inTryOut: Identity {
    var new = self
    (new.auditN, new.auditHash, new.auditEpoch, new.auditNote) = (nil, nil, nil, nil)
    (new.knownDevices, new.arrivals, new.link, new.earlier) = (nil, nil, nil, nil)
    new.lock = nil
    // So nothing is made or told of the secret of the real pairing.
    new.gaveSecret = true
    return new
  }
}

/// Signs the requests of this device and has no other key. Nothing is made, given or removed through it.
struct RequestKeysOnly: KeyVault {
  let real: any KeyVault

  var biometry: Biometry { real.biometry }
  var approvalKeyKind: String { real.approvalKeyKind }
  func signers(_ ref: KeyRef) throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?)
  {
    (try real.signers(ref).device, nil)
  }
  func approvalState(_ ref: KeyRef) -> ApprovalKeyState { .missing }
  func approvalKeyId(_ ref: KeyRef) -> String? { nil }
  func linkSecret(_ ref: KeyRef) -> Data? { nil }
  func pushKey(_ ref: KeyRef) -> (any PushKey)? { nil }

  func makeDeviceKey(_ ref: KeyRef) throws -> any DeviceSigner { throw KeyVaultError.noKeys }
  func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner { throw KeyVaultError.noKeys }
  func makeLinkKey(_ ref: KeyRef) throws -> String { throw KeyVaultError.noKeys }
  func makePushKey(_ ref: KeyRef) throws -> any PushKey { throw KeyVaultError.noKeys }
  func continuitySecret(_ ref: KeyRef) throws -> Data { throw KeyVaultError.noKeys }
  func vaultKey(_ ref: KeyRef) throws -> String { throw KeyVaultError.noKeys }
  func ask(_ ref: KeyRef, for use: GestureUse, reason: String) async throws -> any OwnerGesture {
    throw KeyVaultError.noKeys
  }
  func look(_ ref: KeyRef, reason: String) async throws -> any KeptLook {
    throw KeyVaultError.noKeys
  }
  func carry(from: KeyRef, to: KeyRef) throws { throw KeyVaultError.noKeys }
  func give(_ from: KeyRef, to: KeyRef) throws { throw KeyVaultError.noKeys }
  func destroyApproval(_ ref: KeyRef) {}
  func destroy(_ ref: KeyRef) {}
  func destroy(allBut kept: [KeyRef]) {}
}

/// Shows nothing and takes nothing away. What stands on the screen of this device is of the real bots.
struct NoNotices: Notifier {
  func register() -> PushRegistration? { nil }
  func show(_ notice: Notice) {}
  func schedule(_ notice: Notice, _ time: NoticeTime) {}
  func withdraw(_ ids: [String]) {}
  func delivered() -> [String] { [] }
  func pending() -> [String] { [] }
  func setBadge(_ count: Int) {}
  func set(categories: [NoticeCategory]) {}
  func replies() -> AsyncStream<NoticeReply> { AsyncStream { $0.finish() } }
}

/// The owner can still look at a page. Nothing is filled in elsewhere and nobody signs in.
struct PagesOnly: LinkOpener {
  let real: any LinkOpener

  func browse(_ url: URL) async -> Bool { await real.browse(url) }
  func consent(_ url: URL, callbackScheme: String) throws -> URL { throw CancellationError() }
  @MainActor var fillsInMessages: Bool { real.fillsInMessages }
  func compose(_ request: ComposeRequest) -> ComposeResult { .failed }
}

/// The way of the open app, lent to its try-out. The app itself opens, rests and closes it, and follows its relays. Files
/// go up over `send`: the system knows its transfers by the file alone, and could take one of the real bots for ours.
struct LentWay: Transport {
  let real: any Transport

  var path: PathState { real.path }
  var pathChanges: AsyncStream<PathState> { real.pathChanges }
  var isCostly: Bool { real.isCostly }
  func send(_ request: WireRequest) async throws -> WireAnswer { try await real.send(request) }
  func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
    try await real.fetch(request, to: file)
  }
  func open(_ request: WireRequest) async throws -> any Socket { try await real.open(request) }
}

/// The pairing as a try-out sees it, for as long as that is open.
final class LentIdentity: IdentityStore {
  private let value: Mutex<PairingRecord?>

  init(_ identity: Identity) { value = Mutex(.paired(identity)) }
  func load() -> PairingRecord? { value.withLock { $0 } }
  func save(_ record: PairingRecord) { value.withLock { $0 = record } }
  func clear() { value.withLock { $0 = nil } }
}
