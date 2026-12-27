import CryptoKit
import Foundation

/// The digits that a code seed gives now (RFC 6238), from the seed itself or from the address that a site draws as a
/// square. Nil for a seed that is neither.
public struct TimeCode: Sendable, Equatable {
  private enum Hash: String {
    case sha1 = "SHA1"
    case sha256 = "SHA256"
    case sha512 = "SHA512"
  }
  private let secret: Data
  private let hash: Hash
  private let digits: Int
  public let period: Int

  public init?(_ seed: String) {
    let text = seed.trimmingCharacters(in: .whitespacesAndNewlines)
    var fields: [String: String] = [:]
    if text.lowercased().hasPrefix("otpauth://") {
      guard let parts = URLComponents(string: text), parts.host?.lowercased() == "totp" else {
        return nil
      }
      for item in parts.queryItems ?? [] { fields[item.name.lowercased()] = item.value }
    } else {
      fields["secret"] = text
    }
    guard let secret = Self.bytes(fields["secret"] ?? ""), !secret.isEmpty,
      let hash = Hash(rawValue: (fields["algorithm"] ?? "SHA1").uppercased()),
      let digits = Int(fields["digits"] ?? "6"), (6...8).contains(digits),
      let period = Int(fields["period"] ?? "30"), (15...300).contains(period)
    else { return nil }
    (self.secret, self.hash, self.digits, self.period) = (secret, hash, digits, period)
  }

  public func digits(at date: Date) -> String {
    let step = UInt64(max(0, date.timeIntervalSince1970)) / UInt64(period)
    let message = withUnsafeBytes(of: step.bigEndian) { Data($0) }
    let key = SymmetricKey(data: secret)
    let mac: [UInt8] =
      switch hash {
      case .sha1: Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: key))
      case .sha256: Array(HMAC<SHA256>.authenticationCode(for: message, using: key))
      case .sha512: Array(HMAC<SHA512>.authenticationCode(for: message, using: key))
      }
    let start = Int(mac[mac.count - 1] & 15)
    let number = mac[start..<start + 4].reduce(UInt32(0)) { $0 << 8 | UInt32($1) } & 0x7FFF_FFFF
    let text = String(UInt64(number) % (0..<digits).reduce(UInt64(1)) { all, _ in all * 10 })
    return String(repeating: "0", count: digits - text.count) + text
  }

  /// RFC 4648 base 32. Sites print it in groups and in small letters.
  private static func bytes(_ text: String) -> Data? {
    let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    var (bits, count) = (UInt32(0), 0)
    var data = Data()
    for letter in text.uppercased() where !" -=".contains(letter) {
      guard let value = letters.firstIndex(of: letter) else { return nil }
      bits = bits << 5 | UInt32(value)
      count += 5
      if count >= 8 {
        count -= 8
        data.append(UInt8(truncatingIfNeeded: bits >> UInt32(count)))
      }
    }
    return data
  }
}
