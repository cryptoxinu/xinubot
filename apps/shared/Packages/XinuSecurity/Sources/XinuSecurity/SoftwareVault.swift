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
      public var device: P256.Signing.PrivateKey?
      public var approval: P256.Signing.PrivateKey?
      public var newDevice: P256.Signing.PrivateKey?
      public var newApproval: P256.Signing.PrivateKey?
      /// What the next Face ID prompt does.
      public var nextPrompt: Prompt = .accept
      /// The reasons that were shown, one for each prompt.
      public var prompts: [String] = []
      public var facesChanged = false
    }

    public enum Prompt: Sendable { case accept, cancel }

    public let state: Mutex<State>
    public let biometry: Biometry

    public init(biometry: Biometry = .faceID) {
      self.biometry = biometry
      state = Mutex(State())
    }

    public var approvalKeyKind: String { "software" }

    public func makeDeviceKey() -> any DeviceSigner {
      let key = P256.Signing.PrivateKey()
      state.withLock { $0.newDevice = key }
      return SoftwareDeviceSigner(pair: key)
    }

    public func makeApprovalKey() throws -> any ApprovalSigner {
      guard biometry != .none else { throw KeyVaultError.noBiometry }
      let key = P256.Signing.PrivateKey()
      state.withLock { $0.newApproval = key }
      return SoftwareApprovalSigner(pair: key, vault: self)
    }

    public func signers() throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?) {
      try state.withLock {
        guard let device = $0.device else { throw KeyVaultError.noKeys }
        let approval = $0.facesChanged ? nil : $0.approval
        return (
          SoftwareDeviceSigner(pair: device),
          approval.map { SoftwareApprovalSigner(pair: $0, vault: self) }
        )
      }
    }

    public func keepNewKeys() throws {
      try state.withLock {
        guard let key = $0.newApproval else { throw KeyVaultError.noKeys }
        $0.approval = key
        $0.device = $0.newDevice ?? $0.device
        $0.newApproval = nil
        $0.newDevice = nil
        $0.facesChanged = false
      }
    }

    public func dropNewKeys() {
      state.withLock {
        $0.newApproval = nil
        $0.newDevice = nil
      }
    }

    public func destroy() {
      state.withLock {
        $0.device = nil
        $0.approval = nil
        $0.newDevice = nil
        $0.newApproval = nil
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
    let vault: SoftwareVault
    var publicKey: String { base64url(pair.publicKey.x963Representation) }
    var keyId: String { base64url(Data(SHA256.hash(data: pair.publicKey.x963Representation))) }

    func sign(_ bodies: [SignedBody], reason: String) async throws -> [String] {
      try vault.state.withLock {
        $0.prompts.append(reason)
        defer { $0.nextPrompt = .accept }
        if $0.facesChanged { throw KeyVaultError.approvalKeyDead }
        if $0.nextPrompt == .cancel { throw KeyVaultError.cancelled }
      }
      return try bodies.map {
        base64url(try pair.signature(for: Data($0.canonicalText().utf8)).rawRepresentation)
      }
    }
  }

  public final class MemoryIdentityStore: IdentityStore {
    private let value: Mutex<Identity?>
    public init(_ identity: Identity? = nil) { value = Mutex(identity) }
    public func load() -> Identity? { value.withLock { $0 } }
    public func save(_ identity: Identity) { value.withLock { $0 = identity } }
    public func clear() { value.withLock { $0 = nil } }
  }
#endif
