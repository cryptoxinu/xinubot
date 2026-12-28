import Foundation
import XinuProtocol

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

  /// As a device of the owner made it from their key and sent it: the JSON of a bundle, in a text.
  init(sent value: JSONValue) throws {
    guard let text = value.text, text.utf8.count <= 4096,
      let bundle = try? JSONDecoder().decode(KeyBundle.self, from: Data(text.utf8)),
      bundle.ageIdentity.hasPrefix("AGE-SECRET-KEY-1"), !bundle.fingerprint.isEmpty,
      // 32 bytes as base64url.
      bundle.macKey.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
    else {
      // What was wrong with it could quote it.
      throw HelperFailure(.invalidArgument, "this is no working key of a recovery key")
    }
    self = bundle
  }

  /// Whether both came from one recovery key.
  public func isOfTheKey(of other: KeyBundle) -> Bool {
    (ageIdentity, macKey) == (other.ageIdentity, other.macKey)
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

  /// Once the owner has shown that they hold the paper. The bundle is one item, so there are never halves of two keys; the
  /// point of the vault, which others read by its own name, follows it.
  public func keepBackupKey(_ bundle: KeyBundle) throws {
    let before = try vault.read(Self.backupKey)
    try vault.write(Self.backupKey, JSONEncoder().encode(bundle))
    do {
      try writePoint(of: bundle)
    } catch {
      if let before {
        try? vault.write(Self.backupKey, before)
      } else {
        try? vault.delete(Self.backupKey)
      }
      throw error
    }
  }
  func writePoint(of bundle: KeyBundle) throws {
    guard let point = bundle.vaultPoint.map({ Data($0.utf8) }) else { return }
    if try vault.read(Self.vaultPoint) != point { try vault.write(Self.vaultPoint, point) }
  }

  // -- A restore

  /// No name that the daemon can say begins so, and neither does one that waits for the owner's word on its device
  /// (`waiting`): that one belongs to the host that is here, and only a restore ends it.
  static let aside = "before."

  /// Before a restore: a second copy of what the restore ends or writes over. The state of the helper notes that all of
  /// it is there, and only then does any of it go.
  func copyAside() throws {
    try forgetAside()
    for secret in try vault.list() where AtRestore(secret.name)?.goesAside == true {
      if let value = try vault.read(secret.name) {
        try vault.write(Self.aside + secret.name, value)
      }
    }
  }
  /// This Mac gets a new key of its own, and what belongs to a sign-in does not outlive the host that had it (rule 22).
  func forgetHost() throws {
    for secret in try vault.list() where AtRestore(secret.name) == .ends {
      try vault.delete(secret.name)
    }
  }
  /// All is as `copyAside` found it.
  func bringBack() throws {
    let names = try vault.list().map(\.name)
    let old = names.filter { $0.hasPrefix(Self.aside) }.map {
      String($0.dropFirst(Self.aside.count))
    }
    for name in old {
      if let value = try vault.read(Self.aside + name) { try vault.write(name, value) }
    }
    for name in names where AtRestore(name)?.goesAside == true && !old.contains(name) {
      try vault.delete(name)
    }
  }
  func forgetAside() throws {
    for secret in try vault.list() where secret.name.hasPrefix(Self.aside) {
      try vault.delete(secret.name)
    }
  }
}
