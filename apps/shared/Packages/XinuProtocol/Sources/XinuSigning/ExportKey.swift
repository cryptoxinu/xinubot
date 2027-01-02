import CryptoKit
import Foundation

/// The key of one export. The device of the owner makes it and shows it once; what leaves the device is `recipient`,
/// which opens nothing.
public struct ExportKey: Sendable, Equatable {
  private let bytes: [UInt8]

  public init?(bytes: [UInt8]) {
    guard bytes.count == PaperForm.size else { return nil }
    self.bytes = bytes
  }
  public init() { bytes = SymmetricKey(size: .bits256).withUnsafeBytes(Array.init) }

  public var groups: [String] { PaperForm.groups(bytes, .export) }
  public var text: String { groups.joined(separator: "-") }

  /// The lock that belongs to it, in the form of the program `age`.
  public var recipient: String {
    get throws {
      let secret = HKDF<SHA256>.deriveKey(
        inputKeyMaterial: SymmetricKey(data: bytes), info: Data("xinu-export/age/v1".utf8),
        outputByteCount: PaperForm.size
      ).withUnsafeBytes { Data($0) }
      return Bech32.encode(
        "age",
        try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secret)
          .publicKey.rawRepresentation)
    }
  }
}

/// It does not show itself when something prints it.
extension ExportKey: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "the key of an export" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: [:]) }
}
