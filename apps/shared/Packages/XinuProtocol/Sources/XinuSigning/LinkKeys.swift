import CryptoKit
import Foundation

/// The keys of the link (R-352). They open the way to the daemon and nothing else.
public enum LinkKeys {
  /// 32 random bytes.
  public static func newSecret() -> Data { Curve25519.Signing.PrivateKey().rawRepresentation }

  /// The public key of a secret, 64 hexadecimal digits. Nil when these are not 32 bytes.
  public static func publicKey(of secret: Data) -> String? {
    guard let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: secret) else {
      return nil
    }
    return key.publicKey.rawRepresentation.map { byte in
      let hex = String(byte, radix: 16)
      return hex.count == 1 ? "0" + hex : hex
    }.joined()
  }

  public static func sign(_ data: Data, with secret: Data) -> Data? {
    try? Curve25519.Signing.PrivateKey(rawRepresentation: secret).signature(for: data)
  }

  public static func isPublicKey(_ text: String) -> Bool {
    text.utf8.count == 64
      && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  /// The secret with which a phone calls before it is paired. The host works out the same one from its code.
  public static func secret(ofCode code: Data) -> Data {
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: code), info: Data("XINU1LINK".utf8),
      outputByteCount: 32
    ).withUnsafeBytes { Data($0) }
  }
}
