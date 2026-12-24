import CryptoKit
import Foundation

/// The wrap of R-314: a 256-bit item key, sealed to a P-256 public key with HPKE in base mode. CryptoKit makes a new
/// ephemeral key for each sender, and the item's header is bound in as additional data.
public struct Wrap: Sendable {
  public let encapsulated: Data
  public let sealed: Data
}

/// What an envelope binds: a wrap for one item, version or space opens for no other.
public struct Header: Sendable, Equatable {
  public var item: String
  public var version: Int
  public var space: String
  public var kind: String
  public var fields: [String]

  public init(item: String, version: Int, space: String, kind: String, fields: [String]) {
    (self.item, self.version, self.space, self.kind, self.fields) = (item, version, space, kind, fields)
  }

  /// Each part with its length before it, so that no two headers give the same bytes.
  public var bytes: Data {
    var out = Data()
    for part in [item, String(version), space, kind, String(fields.count)] + fields {
      let utf8 = Data(part.utf8)
      withUnsafeBytes(of: UInt32(utf8.count).bigEndian) { out.append(contentsOf: $0) }
      out.append(utf8)
    }
    return out
  }

  /// A made-up header for run `n`.
  public static func sample(_ n: Int) -> Header {
    Header(item: "itm_\(n)", version: 1 + n % 5, space: "spc_spike", kind: "login", fields: ["user", "password"])
  }
}

public enum VaultWrap {
  public static let suite = HPKE.Ciphersuite.P256_SHA256_AES_GCM_256
  static let info = Data("xinu spike E15 item key".utf8)

  public static func wrap(_ key: SymmetricKey, to recipient: P256.KeyAgreement.PublicKey, header: Header) throws -> Wrap {
    var sender = try HPKE.Sender(recipientKey: recipient, ciphersuite: suite, info: info)
    let plain = key.withUnsafeBytes { Data($0) }
    return Wrap(encapsulated: sender.encapsulatedKey, sealed: try sender.seal(plain, authenticating: header.bytes))
  }

  /// `key` is a software key or one of the Secure Enclave: both are HPKE recipients.
  public static func open<K: HPKEDiffieHellmanPrivateKey>(_ wrap: Wrap, with key: K, header: Header) throws -> SymmetricKey {
    var recipient = try HPKE.Recipient(
      privateKey: key, ciphersuite: suite, info: info, encapsulatedKey: wrap.encapsulated)
    return SymmetricKey(data: try recipient.open(wrap.sealed, authenticating: header.bytes))
  }
}

/// Milliseconds, sorted once.
public struct Times: Sendable {
  let sorted: [Double]
  public init(_ values: [Double]) { sorted = values.sorted() }
  public func at(_ p: Double) -> Double { sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(p * Double(sorted.count)))] }
  public var line: String {
    String(format: "median %.2f ms, p95 %.2f ms, max %.2f ms, sum %.0f ms", at(0.5), at(0.95), sorted.last ?? 0, sorted.reduce(0, +))
  }
}

public func milliseconds<T>(_ body: () throws -> T) rethrows -> (T, Double) {
  let start = ContinuousClock.now
  let value = try body()
  let d = (ContinuousClock.now - start).components
  return (value, Double(d.seconds) * 1000 + Double(d.attoseconds) / 1e15)
}
