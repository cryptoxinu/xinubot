import CryptoKit

/// The signing key of Xinu Host, whose public half a device takes from the QR code. A device believes the public halves
/// of the vault only under this signature, as the daemon carries them (R-314).
public protocol HostSigning: Sendable {
  func publicKey() throws -> P256.Signing.PublicKey
  /// base64url of the raw signature.
  func sign(_ text: String) throws -> String
}
