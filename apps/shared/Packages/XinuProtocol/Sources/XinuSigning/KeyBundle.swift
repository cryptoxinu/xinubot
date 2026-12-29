/// The Keychain item `backup.key`: what seals and opens the backups. It follows from the key on the owner's paper, which
/// is never stored, and does not lead back to it.
public struct KeyBundle: Codable, Sendable, Equatable {
  /// An X25519 secret in the form of the program `age`.
  public let ageIdentity: String
  /// 32 bytes, base64url.
  public let macKey: String
  /// Of the public half. It may be shown.
  public let fingerprint: String
  /// The public half of the pair that opens the vault when no device is left (R-315).
  public let vaultPoint: String?
  /// The public half of the second lock of an export (R-532), in the form of the program `age`.
  public let exportPub: String?

  public init(
    ageIdentity: String, macKey: String, fingerprint: String, vaultPoint: String? = nil,
    exportPub: String? = nil
  ) {
    self.ageIdentity = ageIdentity
    self.macKey = macKey
    self.fingerprint = fingerprint
    self.vaultPoint = vaultPoint
    self.exportPub = exportPub
  }
}

extension KeyBundle: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "the backup key \(fingerprint)" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: ["fingerprint": fingerprint]) }
}
