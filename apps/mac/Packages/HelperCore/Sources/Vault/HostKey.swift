import CryptoKit
import Foundation
import Security
import Synchronization
import XinuProtocol
import XinuSigning

/// The key of this Mac, which opens provisional items and those on "Always" (R-314). It never leaves its place, so who
/// has one can only ask it to open something. A Mac whose Enclave cannot do this gets another implementation here, and
/// nothing else changes.
public protocol VaultHostKey: Sendable {
  func publicKey() throws -> P256.KeyAgreement.PublicKey
  func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient
}

/// Made in the Secure Enclave at the first use: this device only, after the first unlock, without the owner there.
public final class EnclaveHostKey: VaultHostKey {
  static let name = "vault.host"
  private let vault: any SecretVault
  private let key = Mutex<SecureEnclave.P256.KeyAgreement.PrivateKey?>(nil)

  public init(vault: any SecretVault) { self.vault = vault }

  public func publicKey() throws -> P256.KeyAgreement.PublicKey { try load().publicKey }

  public func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
    try HPKE.Recipient(
      privateKey: try load(), ciphersuite: VaultBox.suite, info: info, encapsulatedKey: encapsulated
    )
  }

  private func load() throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
    try key.withLock { held in
      if let held { return held }
      let key: SecureEnclave.P256.KeyAgreement.PrivateKey
      if let handle = try vault.read(Self.name) {
        // Never replaced: a new key would open nothing that the old one holds.
        key = try .init(dataRepresentation: handle)
      } else {
        key = try Self.make()
        try vault.write(Self.name, key.dataRepresentation)
      }
      held = key
      return key
    }
  }

  private static func make() throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
    guard SecureEnclave.isAvailable,
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil)
    else { throw HelperFailure(.vaultUnavailable, "this Mac has no Secure Enclave") }
    return try .init(accessControl: access)
  }
}
