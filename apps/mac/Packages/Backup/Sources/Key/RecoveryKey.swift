import CryptoKit
import Foundation
import HelperCore
import XinuSigning

/// The key on the owner's paper: 32 random bytes. It is made and typed here, is in memory for as long as a window needs
/// it, and lies in no file, log, clipboard or Keychain. The same code stands in the daemon, and
/// `proto/vectors/backup-v1.json` keeps the two alike.
public struct RecoveryKey: Sendable, Equatable {
  public enum Fault: Error, Equatable {
    case length, letters
    /// Another key than the one that the backups lie under.
    case other
  }

  static let size = 32
  static let checkLabel = "xinu-backup/check/v1"
  static let groupCount = 14
  private static let letters = 52
  private static let checks = 4

  let bytes: [UInt8]

  init?(bytes: [UInt8]) {
    guard bytes.count == Self.size else { return nil }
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
    let text = Self.plain(typed)
    guard text.count == Self.letters + Self.checks else { throw .length }
    guard let bytes = Crockford.decode(text.prefix(Self.letters)), let key = Self(bytes: bytes),
      key.check == text.suffix(Self.checks)
    else { throw .letters }
    self = key
  }

  static func plain(_ typed: String) -> String {
    let swaps: [Character: Character] = ["O": "0", "I": "1", "L": "1"]
    return String(
      typed.uppercased().filter { !$0.isWhitespace && $0 != "-" }.map { swaps[$0] ?? $0 })
  }

  private var check: String {
    String(
      Crockford.encode(SHA256.hash(data: Data(Self.checkLabel.utf8) + bytes)).prefix(Self.checks))
  }

  /// 14 groups of four. The last one shows a typing error.
  public var groups: [String] {
    let text = Array(Crockford.encode(bytes) + check)
    return stride(from: 0, to: text.count, by: 4).map { String(text[$0..<$0 + 4]) }
  }
  public var text: String { groups.joined(separator: "-") }

  /// What the host keeps of it.
  public struct Derived: Sendable, Equatable {
    public let bundle: KeyBundle
    /// The public half of the pair that opens the vault when no device is left (R-315).
    public let vaultPoint: String
  }

  public func derive() throws -> Derived {
    let secret = part("xinu-backup/age/v1")
    let recipient = Bech32.encode(
      "age",
      try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secret)
        .publicKey.rawRepresentation)
    let vault = try P256.KeyAgreement.PrivateKey(rawRepresentation: part("vault-recovery-v1"))
    return Derived(
      bundle: KeyBundle(
        ageIdentity: Bech32.encode("age-secret-key-", secret).uppercased(),
        macKey: base64url(part("xinu-backup/mac/v1")),
        fingerprint: String(sha256Hex(recipient).prefix(16))),
      vaultPoint: base64url(vault.publicKey.x963Representation))
  }

  private func part(_ info: String) -> Data {
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: bytes), info: Data(info.utf8),
      outputByteCount: Self.size
    ).withUnsafeBytes { Data($0) }
  }
}

/// Neither shows itself when something prints it.
extension RecoveryKey: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "a recovery key" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: [:]) }
}
