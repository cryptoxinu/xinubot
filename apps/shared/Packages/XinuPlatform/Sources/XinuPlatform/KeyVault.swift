import CryptoKit
import Foundation
import XinuSigning
import XinuVaultBox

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

/// One yes of the owner by face or finger, and what it may do until it is let go: sign with the approval key, and open
/// what is sealed for the vault key of this device.
public protocol OwnerGesture: VaultKeyHolder, Sendable {
  /// The id of the approval key.
  var keyId: String { get }
  func sign(_ bodies: [SignedBody]) throws -> [String]
}

/// One look at the face or one touch, kept for as long as the app is open (R-703). It signs without asking again. Whether
/// the system lets it do so for long is the system's to say: when it no longer does, `sign` throws, and it never asks
/// anything by itself.
public protocol KeptLook: Sendable {
  /// The id of the approval key.
  var keyId: String { get }
  func sign(_ bodies: [SignedBody]) throws -> [String]
  /// Nothing can be signed with it from here on.
  func end()
}

/// What a gesture is wanted for.
public enum GestureUse: Sendable { case open, openAndSign }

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
  /// It was not the face or the finger of the owner, however often they tried.
  case notRecognised
  case noBiometry
  /// The lid is closed, or it rests after too many tries. The key is still good.
  case sensorResting
  case noKeys
  case keychain(Int32)
}

/// What the approval key of this device is good for now.
public enum ApprovalKeyState: Sendable, Equatable {
  case usable
  /// The enrolled face or fingers are others now. It never signs again.
  case changed
  /// The sensor cannot be reached for now: the lid is closed, or it rests after too many tries.
  case resting
  /// It was never made, or it was given up.
  case missing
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

/// The keys of this device: two that sign, one that opens the vault, and the one of the link.
public protocol KeyVault: Sendable {
  var biometry: Biometry { get }
  /// "enclave", or "software" in a test build.
  var approvalKeyKind: String { get }
  /// New keys lie beside the present ones. They count from the moment the saved pairing names them, so a pairing that
  /// fails changes nothing.
  func makeDeviceKey(_ ref: KeyRef) throws -> any DeviceSigner
  func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner
  /// The key by which the link knows this device (R-351). It opens the way to the daemon and proves nothing there.
  /// Gives the public part.
  func makeLinkKey(_ ref: KeyRef) throws -> String
  /// Nil when there is none.
  func linkSecret(_ ref: KeyRef) throws -> Data?
  /// The 32 bytes by which this device will know its daemon again after a restore. They are made when they are first
  /// asked for, and only the daemon of this pairing is ever told.
  func continuitySecret(_ ref: KeyRef) throws -> Data
  /// Copies what stays with this device when its daemon comes back from a backup under a key of its own: the key that
  /// signs requests. It comes before any new key of `to`, and what is named `from` is left alone. A device that gets new
  /// keys keeps the old one so for the Mac it came back from.
  func carry(from: KeyRef, to: KeyRef) throws
  /// Puts all keys of a name under another one. A Mac makes its keys before it knows for which daemon (R-519).
  func give(_ from: KeyRef, to: KeyRef) throws
  /// `approval` is nil unless it can be used now.
  func signers(_ ref: KeyRef) throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?)
  /// The public half of the key that the owner's key is sealed for on this device, as it travels. It is made when it is
  /// first asked for, under the face or the fingers of the approval key, and never without that key.
  func vaultKey(_ ref: KeyRef) throws -> String
  /// Asks for the face or the finger once, with no way around it by a code.
  func ask(_ ref: KeyRef, for use: GestureUse, reason: String) async throws -> any OwnerGesture
  /// Asks for the face or the finger once, to sign with the approval key now and as long as the look is kept.
  func look(_ ref: KeyRef, reason: String) async throws -> any KeptLook
  /// Read anew each time: a lid closes and a finger is added without a word to the app.
  func approvalState(_ ref: KeyRef) throws -> ApprovalKeyState
  /// The name of that key at the daemon, also of one that no longer signs. Nil when there is none.
  func approvalKeyId(_ ref: KeyRef) throws -> String?
  /// Gives the right to approve up, and with it the key that opens the vault. The other keys stay.
  func destroyApproval(_ ref: KeyRef) throws
  /// The key of the pushes, or nil before one was made. The notification extension reads this one and no other.
  func pushKey(_ ref: KeyRef) throws -> (any PushKey)?
  func makePushKey(_ ref: KeyRef) throws -> any PushKey
  func destroy(_ ref: KeyRef) throws
  /// Removes the keys of all names but these.
  func destroy(allBut kept: [KeyRef]) throws
}
