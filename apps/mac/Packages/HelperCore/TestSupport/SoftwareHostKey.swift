import CryptoKit
import Foundation
import HelperCore

/// A key in memory, for tests on a machine without an Enclave. It lives in this library, which no app links.
public struct SoftwareHostKey: VaultHostKey {
  private let raw: Data
  public init() { raw = P256.KeyAgreement.PrivateKey().rawRepresentation }
  private func key() throws -> P256.KeyAgreement.PrivateKey { try .init(rawRepresentation: raw) }
  public func publicKey() throws -> P256.KeyAgreement.PublicKey { try key().publicKey }
  public func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
    try HPKE.Recipient(
      privateKey: try key(), ciphersuite: .P256_SHA256_AES_GCM_256, info: info,
      encapsulatedKey: encapsulated)
  }
}
