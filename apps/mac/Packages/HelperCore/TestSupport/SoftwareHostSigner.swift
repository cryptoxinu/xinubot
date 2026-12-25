import CryptoKit
import Foundation
import HelperCore
import XinuSigning

/// The signing key of Xinu Host in memory, for tests.
public struct SoftwareHostSigner: HostSigning {
  private let raw = P256.Signing.PrivateKey().rawRepresentation
  public init() {}
  private func key() throws -> P256.Signing.PrivateKey { try .init(rawRepresentation: raw) }
  public func publicKey() throws -> P256.Signing.PublicKey { try key().publicKey }
  public func sign(_ text: String) throws -> String {
    base64url(try key().signature(for: Data(text.utf8)).rawRepresentation)
  }
}
