#if DEBUG
  import CryptoKit
  import Foundation
  import Synchronization
  import XinuPlatform
  import XinuSigning

  /// Keys in memory, for tests, previews and the simulator. No release build holds it, and only a development daemon
  /// accepts it.
  public final class SoftwareVault: KeyVault {
    public struct State: Sendable {
      public var device: [KeyRef: P256.Signing.PrivateKey] = [:]
      public var approval: [KeyRef: P256.Signing.PrivateKey] = [:]
      public var push: [KeyRef: P256.KeyAgreement.PrivateKey] = [:]
      public var link: [KeyRef: Data] = [:]
      public var continuity: [KeyRef: Data] = [:]
      /// What the next Face ID prompt does.
      public var nextPrompt: Prompt = .accept
      /// Happens once while the next prompt is up, after the bytes to sign were made.
      public var whileAsked: (@Sendable () async -> Void)?
      /// The reasons that were shown, one for each prompt.
      public var prompts: [String] = []
      /// The approval keys that a change of the enrolled face has ended.
      public var dead: Set<KeyRef> = []
      /// The lid is closed.
      public var isResting = false

      public mutating func changeFaces() { dead.formUnion(approval.keys) }
    }

    public enum Prompt: Sendable { case accept, cancel }

    public let state: Mutex<State>
    public let biometry: Biometry

    public init(biometry: Biometry = .faceID) {
      self.biometry = biometry
      state = Mutex(State())
    }

    public var approvalKeyKind: String { "software" }

    public func makeDeviceKey(_ ref: KeyRef) -> any DeviceSigner {
      let key = P256.Signing.PrivateKey()
      state.withLock { $0.device[ref] = key }
      return SoftwareDeviceSigner(pair: key)
    }

    public func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner {
      guard biometry != .none else { throw KeyVaultError.noBiometry }
      let key = P256.Signing.PrivateKey()
      state.withLock {
        $0.approval[ref] = key
        $0.dead.remove(ref)
      }
      return SoftwareApprovalSigner(pair: key, ref: ref, vault: self)
    }

    public func makeLinkKey(_ ref: KeyRef) throws -> String {
      let secret = LinkKeys.newSecret()
      state.withLock { $0.link[ref] = secret }
      return LinkKeys.publicKey(of: secret) ?? ""
    }

    public func linkSecret(_ ref: KeyRef) -> Data? { state.withLock { $0.link[ref] } }

    public func continuitySecret(_ ref: KeyRef) -> Data {
      state.withLock {
        let secret = $0.continuity[ref] ?? LinkKeys.newSecret()
        $0.continuity[ref] = secret
        return secret
      }
    }

    public func carry(from: KeyRef, to: KeyRef) throws {
      try state.withLock {
        guard let key = $0.device[from] else { throw KeyVaultError.noKeys }
        $0.device[to] = key
      }
    }

    public func give(_ from: KeyRef, to: KeyRef) throws {
      try state.withLock {
        guard let key = $0.device[from] else { throw KeyVaultError.noKeys }
        $0.device[to] = key
        $0.approval[to] = $0.approval[from]
        $0.push[to] = $0.push[from]
        $0.link[to] = $0.link[from]
        $0.continuity[to] = $0.continuity[from]
      }
    }

    public func approvalState(_ ref: KeyRef) -> ApprovalKeyState {
      state.withLock {
        if $0.approval[ref] == nil { return .missing }
        if $0.dead.contains(ref) { return .changed }
        return $0.isResting ? .resting : .usable
      }
    }

    public func approvalKeyId(_ ref: KeyRef) -> String? {
      state.withLock { $0.approval[ref] }.map {
        base64url(Data(SHA256.hash(data: $0.publicKey.x963Representation)))
      }
    }

    public func destroyApproval(_ ref: KeyRef) {
      state.withLock {
        $0.approval[ref] = nil
        $0.dead.remove(ref)
      }
    }

    public func signers(_ ref: KeyRef) throws -> (
      device: any DeviceSigner, approval: (any ApprovalSigner)?
    ) {
      try state.withLock {
        guard let device = $0.device[ref] else { throw KeyVaultError.noKeys }
        let approval = $0.dead.contains(ref) || $0.isResting ? nil : $0.approval[ref]
        return (
          SoftwareDeviceSigner(pair: device),
          approval.map { SoftwareApprovalSigner(pair: $0, ref: ref, vault: self) }
        )
      }
    }

    public func pushKey(_ ref: KeyRef) -> (any PushKey)? {
      state.withLock { $0.push[ref] }.map(AgreementKey.init)
    }

    public func makePushKey(_ ref: KeyRef) -> any PushKey {
      let key = P256.KeyAgreement.PrivateKey()
      state.withLock { $0.push[ref] = key }
      return AgreementKey(key)
    }

    public func destroy(_ ref: KeyRef) {
      state.withLock {
        $0.push[ref] = nil
        $0.device[ref] = nil
        $0.approval[ref] = nil
        $0.link[ref] = nil
        $0.continuity[ref] = nil
      }
    }

    public func destroy(allBut kept: [KeyRef]) {
      state.withLock {
        $0.device = $0.device.filter { kept.contains($0.key) }
        $0.approval = $0.approval.filter { kept.contains($0.key) }
        $0.push = $0.push.filter { kept.contains($0.key) }
        $0.link = $0.link.filter { kept.contains($0.key) }
        $0.continuity = $0.continuity.filter { kept.contains($0.key) }
      }
    }
  }

  private struct SoftwareDeviceSigner: DeviceSigner {
    let pair: P256.Signing.PrivateKey
    var publicKey: String { base64url(pair.publicKey.x963Representation) }
    var keyId: String { base64url(Data(SHA256.hash(data: pair.publicKey.x963Representation))) }
    func sign(_ bytes: Data) throws -> String {
      base64url(try pair.signature(for: bytes).rawRepresentation)
    }
  }

  private struct SoftwareApprovalSigner: ApprovalSigner {
    let pair: P256.Signing.PrivateKey
    let ref: KeyRef
    let vault: SoftwareVault
    var publicKey: String { base64url(pair.publicKey.x963Representation) }
    var keyId: String { base64url(Data(SHA256.hash(data: pair.publicKey.x963Representation))) }

    func sign(_ bodies: [SignedBody], reason: String) async throws -> [String] {
      try vault.state.withLock {
        $0.prompts.append(reason)
        defer { $0.nextPrompt = .accept }
        if $0.dead.contains(ref) { throw KeyVaultError.approvalKeyDead }
        if $0.isResting { throw KeyVaultError.sensorResting }
        if $0.nextPrompt == .cancel { throw KeyVaultError.cancelled }
      }
      let meanwhile = vault.state.withLock { state in
        defer { state.whileAsked = nil }
        return state.whileAsked
      }
      await meanwhile?()
      return try bodies.map {
        base64url(try pair.signature(for: Data($0.canonicalText().utf8)).rawRepresentation)
      }
    }
  }

  public final class MemoryIdentityStore: IdentityStore {
    public let noticePictures: NoticePictures? = NoticePictures()
    private let value: Mutex<PairingRecord?>
    public init(_ identity: Identity? = nil) { value = Mutex(identity.map(PairingRecord.paired)) }
    public func load() -> PairingRecord? { value.withLock { $0 } }
    public func save(_ record: PairingRecord) { value.withLock { $0 = record } }
    public func clear() { value.withLock { $0 = nil } }
  }
#endif
