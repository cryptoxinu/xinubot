import CryptoKit
import Foundation

/// How a key of 32 bytes is written for people: 14 groups of four, of which the last shows a typing error. Its check says
/// too of which kind the key is. The same code stands in the daemon, and `proto/vectors/` keeps the two alike.
public enum PaperForm {
  public enum Kind: String, Sendable {
    /// On the paper of the owner. It opens the backups and each export of its time.
    case recovery = "xinu-backup/check/v1"
    /// Of one export alone.
    case export = "xinu-export/check/v1"
  }
  public enum Fault: Error, Equatable { case length, letters }

  public static let size = 32
  public static let groupCount = 14
  /// Before the text in the picture of a recovery key.
  public static let recoveryPrefix = "xinu-recovery:"
  private static let letters = 52
  private static let checks = 4

  public static func groups(_ bytes: [UInt8], _ kind: Kind) -> [String] {
    let text = Array(Crockford.encode(bytes) + check(bytes, kind))
    return stride(from: 0, to: text.count, by: 4).map { String(text[$0..<$0 + 4]) }
  }

  /// As somebody types it: in any case, with any spaces and dashes, and with O for 0 and I or L for 1.
  public static func read(_ typed: String, as kinds: [Kind]) throws(Fault) -> ([UInt8], Kind) {
    let text = plain(typed)
    guard text.count == letters + checks else { throw .length }
    guard let bytes = Crockford.decode(text.prefix(letters)), bytes.count == size,
      let kind = kinds.first(where: { check(bytes, $0) == text.suffix(checks) })
    else { throw .letters }
    return (bytes, kind)
  }

  /// Its letters alone.
  public static func plain(_ typed: String) -> String {
    let swaps: [Character: Character] = ["O": "0", "I": "1", "L": "1"]
    let typed = typed.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    let isCode = typed.hasPrefix(recoveryPrefix.uppercased())
    return String(
      typed.dropFirst(isCode ? recoveryPrefix.count : 0)
        .filter { !$0.isWhitespace && $0 != "-" }.map { swaps[$0] ?? $0 })
  }

  private static func check(_ bytes: [UInt8], _ kind: Kind) -> String {
    let digest = SHA256.hash(data: Data(kind.rawValue.utf8) + bytes)
    return String(Crockford.encode(digest).prefix(checks))
  }
}
