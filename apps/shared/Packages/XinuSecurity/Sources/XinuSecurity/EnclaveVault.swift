import CryptoKit
import Foundation
import LocalAuthentication
import Security
import XinuPlatform
import XinuSigning

/// Both signing keys in the Secure Enclave. The Keychain holds only the sealed blobs that the Enclave gave out.
public struct EnclaveVault: KeyVault {
  private let device: KeychainItem
  private let approval: KeychainItem
  private let faces: KeychainItem
  private let newDevice: KeychainItem
  private let newApproval: KeychainItem

  public init(service: String, group: String? = nil) {
    device = KeychainItem(service: service, account: "device-key", group: group)
    approval = KeychainItem(service: service, account: "approval-key", group: group)
    faces = KeychainItem(service: service, account: "approval-key-faces", group: group)
    newDevice = KeychainItem(service: service, account: "device-key-new", group: group)
    newApproval = KeychainItem(service: service, account: "approval-key-new", group: group)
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

  public func makeDeviceKey() throws -> any DeviceSigner {
    let access = try accessControl(
      kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage)
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    try newDevice.write(key.dataRepresentation)
    return EnclaveDeviceSigner(key: key)
  }

  public func makeApprovalKey() throws -> any ApprovalSigner {
    guard biometry != .none else { throw KeyVaultError.noBiometry }
    let access = try accessControl(
      kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet])
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    try newApproval.write(key.dataRepresentation)
    return EnclaveApprovalSigner(key: key, access: access)
  }

  public func signers() throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?) {
    guard let sealed = try device.read() else { throw KeyVaultError.noKeys }
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: sealed)
    return (EnclaveDeviceSigner(key: key), try approvalSigner())
  }

  private func approvalSigner() throws -> (any ApprovalSigner)? {
    // The Enclave refuses a key of an earlier enrolment only when it signs. Comparing the enrolment says so before the
    // owner has read a whole sheet.
    guard let sealed = try approval.read(), try faces.read() == Self.enrolledState() else {
      return nil
    }
    let access = try accessControl(
      kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet])
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: sealed)
    return EnclaveApprovalSigner(key: key, access: access)
  }

  public func keepNewKeys() throws {
    guard let sealed = try newApproval.read() else { throw KeyVaultError.noKeys }
    try approval.write(sealed)
    if let state = Self.enrolledState() { try faces.write(state) }
    if let sealed = try newDevice.read() { try device.write(sealed) }
    try dropNewKeys()
  }

  public func dropNewKeys() throws {
    try newApproval.delete()
    try newDevice.delete()
  }

  public func destroy() throws {
    for item in [approval, faces, newApproval, newDevice, device] { try item.delete() }
  }

  private static func enrolledState() -> Data? {
    let context = LAContext()
    _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    return context.domainState.biometry.stateHash
  }

  private func accessControl(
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
  var publicKey: String { base64url(key.publicKey.x963Representation) }
  var keyId: String { base64url(Data(SHA256.hash(data: key.publicKey.x963Representation))) }

  /// One prompt for the whole list: every signature uses the context that Face ID opened.
  func sign(_ bodies: [SignedBody], reason: String) async throws -> [String] {
    let texts = try bodies.map { try $0.canonicalText() }
    let context = LAContext()
    context.localizedFallbackTitle = ""
    do {
      _ = try await context.evaluateAccessControl(
        access, operation: .useKeySign, localizedReason: reason)
      let open = try SecureEnclave.P256.Signing.PrivateKey(
        dataRepresentation: key.dataRepresentation, authenticationContext: context)
      return try texts.map {
        base64url(try open.signature(for: Data($0.utf8)).rawRepresentation)
      }
    } catch let error as LAError {
      switch error.code {
      case .userCancel, .appCancel, .systemCancel: throw KeyVaultError.cancelled
      case .biometryNotEnrolled, .biometryNotAvailable: throw KeyVaultError.noBiometry
      default: throw error
      }
    }
  }
}

extension SignedBody {
  public func canonicalText() throws -> String {
    switch self {
    case .approval(let body): try canonicalJson(body)
    case .grant(let body): try canonicalJson(body)
    case .owner(let body): try canonicalJson(body)
    }
  }
}
