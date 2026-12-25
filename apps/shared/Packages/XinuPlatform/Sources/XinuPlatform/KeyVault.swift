import CryptoKit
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

/// Opens what the daemon sealed for a push to this device. It signs nothing.
public protocol PushKey: Sendable {
  /// The uncompressed point as base64url, as it travels.
  var publicKey: String { get }
  func key(with point: Data, salt: Data, info: Data) throws -> SymmetricKey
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

/// Names one pairing of this device with one daemon: a hash of the pinned key and a random part. Everything kept here
/// carries it, so what was made for one daemon cannot be opened for another.
public typealias PairingId = String

/// Names the keys of one device id, and with them the pairing they were made for.
public struct KeyRef: Codable, Hashable, Sendable, CustomStringConvertible {
  public let pairing: PairingId
  public let id: String

  /// New keys for the pairing that is named.
  public init(for pairing: PairingId) {
    self.pairing = pairing
    id = UUID().uuidString
  }

  public var description: String { "\(pairing).\(id)" }
}

/// The keys of this device: two that sign, and the one of the link.
public protocol KeyVault: Sendable {
  var biometry: Biometry { get }
  /// "enclave", or "software" in a test build.
  var approvalKeyKind: String { get }
  /// New keys lie beside the present ones. They count from the moment the saved pairing names them, so a pairing that
  /// fails changes nothing.
  func makeDeviceKey(_ ref: KeyRef) throws -> any DeviceSigner
  /// After a restore the Mac knows by this key what it was told before, so it goes on under the new name.
  func keepDeviceKey(of old: KeyRef, as ref: KeyRef) throws -> any DeviceSigner
  func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner
  /// The key by which the link knows this device (R-351). It opens the way to the daemon and proves nothing there.
  /// Gives the public part.
  func makeLinkKey(_ ref: KeyRef) throws -> String
  /// Nil when there is none.
  func linkSecret(_ ref: KeyRef) throws -> Data?
  /// `approval` is nil when there is none or when it is dead.
  func signers(_ ref: KeyRef) throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?)
  /// The key of the pushes, or nil before one was made. The notification extension reads this one and no other.
  func pushKey(_ ref: KeyRef) throws -> (any PushKey)?
  func makePushKey(_ ref: KeyRef) throws -> any PushKey
  func destroy(_ ref: KeyRef) throws
  /// Removes all keys but these. Nil removes all.
  func destroy(allBut ref: KeyRef?) throws
}
