import CryptoKit
import Foundation
import LocalAuthentication
import Security
import XinuCompat
import XinuPlatform
import XinuSigning
import XinuVaultBox

/// The keys that sign and the one that opens the vault lie in the Secure Enclave. The Keychain holds only the sealed
/// blobs that the Enclave gave out, and the key of the link, whose kind the Enclave does not know, with the secret for
/// the time after a restore.
public struct EnclaveVault: KeyVault {
  private let service: String
  private let group: String?
  /// The group that the notification extension reads too. Only the key of the pushes lies there.
  private let shared: String?

  /// How the window of the system wants its line.
  private let prompt: @Sendable (String) -> String

  public init(
    service: String, group: String? = nil, shared: String? = nil,
    prompt: @escaping @Sendable (String) -> String = { $0 }
  ) {
    self.service = service
    self.group = group
    self.shared = shared
    self.prompt = prompt
  }

  /// The kinds of entries for each device id. `faces` is the enrolment that the approval key was made under.
  private enum Part: String, CaseIterable {
    case device = "device-key"
    case approval = "approval-key"
    case faces = "approval-key-faces"
    case vault = "vault-key"
    case push = "push-key"
    case link = "link-key"
    case continuity = "continuity-secret"
  }

  private func item(_ part: Part, _ ref: KeyRef) -> KeychainItem {
    KeychainItem(
      service: service, account: "\(part.rawValue).\(ref)", group: part == .push ? shared : group)
  }

  public var approvalKeyKind: String { "enclave" }

  public var biometry: Biometry {
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else {
      return .none
    }
    return switch context.biometryType {
    case .faceID: .faceID
    case .touchID: .touchID
    default: .none
    }
  }

  public func makeDeviceKey(_ ref: KeyRef) throws -> any DeviceSigner {
    let access = try Self.accessControl(
      kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage)
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    try item(.device, ref).write(key.dataRepresentation)
    return EnclaveDeviceSigner(key: key)
  }

  public func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner {
    guard biometry != .none else { throw KeyVaultError.noBiometry }
    let access = try Self.presence()
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    // The one of the earlier enrolment opens nothing any more, so the vault gets a new one too.
    try item(.vault, ref).delete()
    try item(.approval, ref).write(key.dataRepresentation)
    if let state = Self.enrolledState() { try item(.faces, ref).write(state) }
    return EnclaveApprovalSigner(key: key, access: access, prompt: prompt)
  }

  /// On this device only and after its first unlock, as every entry here.
  public func makeLinkKey(_ ref: KeyRef) throws -> String {
    let secret = LinkKeys.newSecret()
    guard let key = LinkKeys.publicKey(of: secret) else { throw KeyVaultError.noKeys }
    try item(.link, ref).write(secret)
    return key
  }

  public func linkSecret(_ ref: KeyRef) throws -> Data? { try item(.link, ref).read() }

  public func continuitySecret(_ ref: KeyRef) throws -> Data {
    let item = item(.continuity, ref)
    if let secret = try item.read() { return secret }
    let secret = LinkKeys.newSecret()
    try item.write(secret)
    return secret
  }

  /// The blob of the Enclave opens on this device under any name, and removing one leaves the other.
  public func carry(from: KeyRef, to: KeyRef) throws {
    guard let sealed = try item(.device, from).read() else { throw KeyVaultError.noKeys }
    try item(.device, to).write(sealed)
  }

  /// The old name keeps its entries until it is destroyed, so this can be cut off at any step.
  public func give(_ from: KeyRef, to: KeyRef) throws {
    guard try item(.device, from).read() != nil else { throw KeyVaultError.noKeys }
    for part in Part.allCases {
      if let kept = try item(part, from).read() { try item(part, to).write(kept) }
    }
  }

  public func signers(_ ref: KeyRef) throws -> (
    device: any DeviceSigner, approval: (any ApprovalSigner)?
  ) {
    guard let sealed = try item(.device, ref).read() else { throw KeyVaultError.noKeys }
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: sealed)
    return (EnclaveDeviceSigner(key: key), try approvalSigner(ref))
  }

  // The Enclave refuses a key of an earlier enrolment only when it signs. Comparing the enrolment says so before the
  // owner has read a whole sheet.
  public func approvalState(_ ref: KeyRef) throws -> ApprovalKeyState {
    guard try item(.approval, ref).read() != nil else { return .missing }
    let context = LAContext()
    var refusal: NSError?
    let isReady = context.canEvaluatePolicy(
      .deviceOwnerAuthenticationWithBiometrics, error: &refusal)
    let (made, enrolled) = (
      try item(.faces, ref).read(), context.domainState.biometry.stateHash
    )
    if isReady { return made == enrolled ? .usable : .changed }
    // Without a sensor nothing can be compared, unless it says itself that nobody is enrolled any more.
    if (refusal as? LAError)?.code == .biometryNotEnrolled { return .changed }
    if let made, let enrolled, made != enrolled { return .changed }
    return .resting
  }

  public func approvalKeyId(_ ref: KeyRef) throws -> String? {
    guard let sealed = try item(.approval, ref).read() else { return nil }
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: sealed)
    return base64url(Data(SHA256.hash(data: key.publicKey.x963Representation)))
  }

  public func destroyApproval(_ ref: KeyRef) throws {
    for part in [Part.approval, .faces, .vault] { try item(part, ref).delete() }
  }

  private func approvalSigner(_ ref: KeyRef) throws -> (any ApprovalSigner)? {
    guard try approvalState(ref) == .usable, let sealed = try item(.approval, ref).read()
    else { return nil }
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: sealed)
    return EnclaveApprovalSigner(key: key, access: try Self.presence(), prompt: prompt)
  }

  private func approvalKey(_ ref: KeyRef) throws -> Data {
    let state = try approvalState(ref)
    if state == .resting { throw KeyVaultError.sensorResting }
    guard state == .usable, let sealed = try item(.approval, ref).read() else {
      throw KeyVaultError.approvalKeyDead
    }
    return sealed
  }

  public func vaultKey(_ ref: KeyRef) throws -> String {
    _ = try approvalKey(ref)
    if let sealed = try item(.vault, ref).read() {
      return base64url(try Self.opener(sealed).publicKey.x963Representation)
    }
    let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: Self.presence())
    try item(.vault, ref).write(key.dataRepresentation)
    return base64url(key.publicKey.x963Representation)
  }

  public func ask(_ ref: KeyRef, for use: GestureUse, reason: String) async throws
    -> any OwnerGesture
  {
    let approval = try approvalKey(ref)
    guard let vault = try item(.vault, ref).read() else { throw KeyVaultError.noKeys }
    let access = try Self.presence()
    let (signing, opening): (LAContext, LAContext)
    switch use {
    case .open:
      opening = try await Owner.asked(access, .useKeyKeyExchange, prompt(reason))
      signing = opening
    case .openAndSign:
      signing = try await Owner.asked(access, .useKeySign, prompt(reason))
      opening =
        DeviceFacts.oneFaceSignsAndOpens
        ? signing : try await Owner.asked(access, .useKeyKeyExchange, prompt(reason))
    }
    return EnclaveGesture(
      signer: try SecureEnclave.P256.Signing.PrivateKey(
        dataRepresentation: approval, authenticationContext: signing),
      opener: try Self.opener(vault, opening))
  }

  public func look(_ ref: KeyRef, reason: String) async throws -> any KeptLook {
    let approval = try approvalKey(ref)
    let context = try await Owner.asked(try Self.presence(), .useKeySign, prompt(reason))
    // From here on it may fail, and it may not ask.
    context.interactionNotAllowed = true
    return EnclaveLook(
      context: context,
      signer: try SecureEnclave.P256.Signing.PrivateKey(
        dataRepresentation: approval, authenticationContext: context))
  }

  private static func opener(_ sealed: Data, _ context: LAContext? = nil) throws
    -> SecureEnclave.P256.KeyAgreement.PrivateKey
  {
    try SecureEnclave.P256.KeyAgreement.PrivateKey(
      dataRepresentation: sealed, authenticationContext: context)
  }

  // The extension opens a push in its own process, where a key of the Enclave that this app made may not work. So this
  // one is kept by the Keychain. It opens the words of a notice and nothing else.
  public func pushKey(_ ref: KeyRef) throws -> (any PushKey)? {
    try item(.push, ref).read().map { AgreementKey(try .init(rawRepresentation: $0)) }
  }

  public func makePushKey(_ ref: KeyRef) throws -> any PushKey {
    let key = P256.KeyAgreement.PrivateKey()
    try item(.push, ref).write(key.rawRepresentation)
    return AgreementKey(key)
  }

  public func destroy(_ ref: KeyRef) throws {
    for part in Part.allCases { try item(part, ref).delete() }
  }

  public func destroy(allBut kept: [KeyRef]) throws {
    for group in Set([group, shared]) {
      for account in try KeychainItem.accounts(service: service, group: group)
      where Part.allCases.contains(where: { account.hasPrefix($0.rawValue + ".") }) {
        if kept.contains(where: { account.hasSuffix(".\($0)") }) { continue }
        try KeychainItem(service: service, account: account, group: group).delete()
      }
    }
  }

  private static func enrolledState() -> Data? {
    let context = LAContext()
    _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    return context.domainState.biometry.stateHash
  }

  /// The owner in person, as enrolled now, with no way around it by a code.
  private static func presence() throws -> SecAccessControl {
    try accessControl(
      kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet])
  }

  private static func accessControl(
    _ accessible: CFString, _ flags: SecAccessControlCreateFlags
  ) throws -> SecAccessControl {
    guard let access = SecAccessControlCreateWithFlags(nil, accessible, flags, nil) else {
      throw KeyVaultError.keychain(errSecParam)
    }
    return access
  }
}

private struct EnclaveDeviceSigner: DeviceSigner {
  let key: SecureEnclave.P256.Signing.PrivateKey
  var publicKey: String { base64url(key.publicKey.x963Representation) }
  var keyId: String { base64url(Data(SHA256.hash(data: key.publicKey.x963Representation))) }

  func sign(_ bytes: Data) throws -> String {
    base64url(try key.signature(for: bytes).rawRepresentation)
  }
}

private struct EnclaveApprovalSigner: ApprovalSigner, @unchecked Sendable {
  let key: SecureEnclave.P256.Signing.PrivateKey
  // Immutable after it was made; Core Foundation does not say so to the compiler.
  let access: SecAccessControl
  let prompt: @Sendable (String) -> String
  var publicKey: String { base64url(key.publicKey.x963Representation) }
  var keyId: String { base64url(Data(SHA256.hash(data: key.publicKey.x963Representation))) }

  /// One prompt for the whole list: every signature uses the context that Face ID opened.
  func sign(_ bodies: [SignedBody], reason: String) async throws -> [String] {
    let texts = try bodies.map { try $0.canonicalText() }
    let context = try await Owner.asked(access, .useKeySign, prompt(reason))
    let open = try SecureEnclave.P256.Signing.PrivateKey(
      dataRepresentation: key.dataRepresentation, authenticationContext: context)
    return try texts.map { base64url(try open.signature(for: Data($0.utf8)).rawRepresentation) }
  }
}

/// Every use goes with the context that the face opened.
private struct EnclaveGesture: OwnerGesture {
  let signer: SecureEnclave.P256.Signing.PrivateKey
  let opener: SecureEnclave.P256.KeyAgreement.PrivateKey
  var keyId: String { base64url(Data(SHA256.hash(data: signer.publicKey.x963Representation))) }

  func sign(_ bodies: [SignedBody]) throws -> [String] {
    try bodies.map {
      base64url(try signer.signature(for: Data($0.canonicalText().utf8)).rawRepresentation)
    }
  }

  func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
    try HPKE.Recipient(
      privateKey: opener, ciphersuite: VaultBox.suite, info: info, encapsulatedKey: encapsulated)
  }
}

/// The context is set up before it comes here, and after that it is only ended.
private struct EnclaveLook: KeptLook, @unchecked Sendable {
  let context: LAContext
  let signer: SecureEnclave.P256.Signing.PrivateKey
  var keyId: String { base64url(Data(SHA256.hash(data: signer.publicKey.x963Representation))) }

  func sign(_ bodies: [SignedBody]) throws -> [String] {
    try bodies.map {
      base64url(try signer.signature(for: Data($0.canonicalText().utf8)).rawRepresentation)
    }
  }

  func end() { context.invalidate() }
}

private enum Owner {
  static func asked(
    _ access: SecAccessControl, _ operation: LAAccessControlOperation, _ reason: String
  ) async throws -> LAContext {
    let context = LAContext()
    context.localizedFallbackTitle = ""
    do {
      _ = try await context.evaluateAccessControl(
        access, operation: operation, localizedReason: reason)
      return context
    } catch let error as LAError {
      switch error.code {
      case .userCancel, .appCancel, .systemCancel: throw KeyVaultError.cancelled
      case .authenticationFailed: throw KeyVaultError.notRecognised
      case .biometryNotEnrolled: throw KeyVaultError.approvalKeyDead
      case .biometryNotAvailable, .biometryLockout: throw KeyVaultError.sensorResting
      // A keyboard with the sensor is not paired with this Mac, or is off. An iPhone has no name for either.
      case _ where [-12, -13].contains(error.code.rawValue): throw KeyVaultError.sensorResting
      default: throw error
      }
    }
  }
}

extension SignedBody {
  public func canonicalText() throws -> String {
    switch self {
    case .textWork(let body): try canonicalJson(body)
    case .approval(let body): try canonicalJson(body)
    case .series(let body): try canonicalJson(body)
    case .grant(let body): try canonicalJson(body)
    case .owner(let body): try canonicalJson(body)
    }
  }
}
