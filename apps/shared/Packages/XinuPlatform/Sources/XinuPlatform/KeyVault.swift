import Foundation
import XinuSigning

/// Signs every request of this device. Works after the first unlock, without Face ID.
public protocol DeviceSigner: Sendable {
  /// base64url of the SHA-256 of the public key bytes.
  var keyId: String { get }
  /// The uncompressed point as base64url, as it travels.
  var publicKey: String { get }
  func sign(_ bytes: Data) throws -> String
}

/// Signs what permits something. One Face ID, or one touch on a Mac, for the whole list.
public protocol ApprovalSigner: Sendable {
  var keyId: String { get }
  var publicKey: String { get }
  func sign(_ bodies: [SignedBody], reason: String) async throws -> [String]
}

public enum Biometry: Sendable { case faceID, touchID, none }

public enum KeyVaultError: Error, Equatable {
  /// The enrolled face or fingers changed, so the approval key can never sign again.
  case approvalKeyDead
  /// The owner closed the Face ID prompt.
  case cancelled
  case noBiometry
  case noKeys
  case keychain(Int32)
}

/// The two signing keys of this device.
public protocol KeyVault: Sendable {
  var biometry: Biometry { get }
  /// "enclave", or "software" in a test build.
  var approvalKeyKind: String { get }
  /// A new key waits beside the present one until `keepNewKeys`, so a pairing that fails changes nothing.
  func makeDeviceKey() throws -> any DeviceSigner
  func makeApprovalKey() throws -> any ApprovalSigner
  /// The new approval key takes the place of the old one, and so does a new device key if one was made.
  func keepNewKeys() throws
  func dropNewKeys() throws
  /// `approval` is nil when there is none or when it is dead.
  func signers() throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?)
  func destroy() throws
}
