import CryptoKit
import Foundation
import HelperCore
import XinuSigning

/// A key in memory, for tests on a machine without an Enclave. It lives in this library, which no app links.
public struct SoftwareHostSigner: HostSigning {
  private let raw: Data
  public init() { raw = P256.Signing.PrivateKey().rawRepresentation }
  private func key() throws -> P256.Signing.PrivateKey { try .init(rawRepresentation: raw) }
  public func publicKey() throws -> P256.Signing.PublicKey { try key().publicKey }
  public func sign(_ text: String) throws -> String {
    base64url(try key().signature(for: Data(text.utf8)).rawRepresentation)
  }
}
