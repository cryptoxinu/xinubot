import Foundation

/// The Keychain item `backup.key`: what seals and opens the backups. It follows from the key on the owner's paper, which
/// is never stored, and does not lead back to it.
public struct KeyBundle: Codable, Sendable, Equatable {
  /// An X25519 secret in the form of the program `age`.
  public let ageIdentity: String
  /// 32 bytes, base64url.
  public let macKey: String
  /// Of the public half. It may be shown.
  public let fingerprint: String

  public init(ageIdentity: String, macKey: String, fingerprint: String) {
    self.ageIdentity = ageIdentity
    self.macKey = macKey
    self.fingerprint = fingerprint
  }
}

extension KeyBundle: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "the backup key \(fingerprint)" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: ["fingerprint": fingerprint]) }
}

extension Secrets {
  static let backupKey = "backup.key"
  static let vaultPoint = "vault.recovery_pub"

  /// Nil when no key was made on this Mac or typed in.
  public func backupKey() throws -> KeyBundle? {
    guard let data = try vault.read(Self.backupKey) else { return nil }
    guard let bundle = try? JSONDecoder().decode(KeyBundle.self, from: data) else {
      throw HelperFailure(.toolFailed, "the backup key in the Keychain cannot be read")
    }
    return bundle
  }

  /// Once the owner has shown that they hold the paper.
  public func keepBackupKey(_ bundle: KeyBundle, vaultPoint: String) throws {
    try vault.write(Self.vaultPoint, Data(vaultPoint.utf8))
    try vault.write(Self.backupKey, JSONEncoder().encode(bundle))
  }

  /// Before a restore: this Mac gets a new key of its own, and what belongs to a sign-in does not outlive the host that
  /// had it (rule 22).
  func forgetBeforeRestore() throws {
    for secret in try vault.list() {
      switch SecretName(secret.name) {
      case .identity, .connector, .mcp, .hook: try vault.delete(secret.name)
      default: break
      }
    }
  }
}
