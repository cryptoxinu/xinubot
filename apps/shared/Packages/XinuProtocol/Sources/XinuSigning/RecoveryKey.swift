import CryptoKit
import Foundation

/// The key on the owner's paper: 32 random bytes. Xinu Host makes it, or in an installation on the computer of another
/// person the app (R-252). It is in memory for as long as a page needs it, and lies in no file, log, clipboard or Keychain.
/// The same code stands in the daemon, and `proto/vectors/backup-v1.json` keeps the two alike.
public struct RecoveryKey: Sendable, Equatable {
  public enum Fault: Error, Equatable {
    case length, letters
    /// Another key than the one that the backups lie under.
    case other
  }

  public static let groupCount = PaperForm.groupCount

  let bytes: [UInt8]

  public init?(bytes: [UInt8]) {
    guard bytes.count == PaperForm.size else { return nil }
    self.bytes = bytes
  }

  public static func make() -> RecoveryKey {
    while true {
      let bytes = SymmetricKey(size: .bits256).withUnsafeBytes(Array.init)
      // One in four thousand million gives no key pair for the vault. Then another one is made.
      if let key = RecoveryKey(bytes: bytes), (try? key.derive()) != nil { return key }
    }
  }

  /// As somebody types it: in any case, with any spaces and dashes, and with O for 0 and I or L for 1.
  public init(typed: String) throws(Fault) {
    do { bytes = try PaperForm.read(typed, as: [.recovery]).0 } catch {
      throw error == .length ? .length : .letters
    }
  }

  public static func plain(_ typed: String) -> String { PaperForm.plain(typed) }

  /// 14 groups of four. The last one shows a typing error.
  public var groups: [String] { PaperForm.groups(bytes, .recovery) }
  public var text: String { groups.joined(separator: "-") }
  /// For the picture. The camera of a phone offers to search the web for a plain text, and does not for this.
  public var code: String { PaperForm.recoveryPrefix + text }

  /// What the host keeps of it.
  public func derive() throws -> KeyBundle {
    let secret = part("xinu-backup/age/v1")
    let recipient = try Self.recipient(secret)
    return KeyBundle(
      ageIdentity: Bech32.encode("age-secret-key-", secret).uppercased(),
      macKey: base64url(part("xinu-backup/mac/v1")),
      fingerprint: String(sha256Hex(recipient).prefix(16)),
      vaultPoint: base64url(try vaultKey().publicKey.x963Representation),
      exportPub: try Self.recipient(part("xinu-export/recovery/v1")))
  }

  /// What opens the vault when no device is left (R-315). For the memory of the helper alone: this Mac keeps its public
  /// half and nothing else of it.
  public func vaultKey() throws -> P256.KeyAgreement.PrivateKey {
    try P256.KeyAgreement.PrivateKey(rawRepresentation: part("vault-recovery-v1"))
  }

  /// The public half in the form of the program `age`.
  private static func recipient(_ secret: Data) throws -> String {
    Bech32.encode(
      "age",
      try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secret)
        .publicKey.rawRepresentation)
  }

  private func part(_ info: String) -> Data {
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: bytes), info: Data(info.utf8),
      outputByteCount: PaperForm.size
    ).withUnsafeBytes { Data($0) }
  }
}

/// Neither shows itself when something prints it.
extension RecoveryKey: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "a recovery key" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: [:]) }
}
