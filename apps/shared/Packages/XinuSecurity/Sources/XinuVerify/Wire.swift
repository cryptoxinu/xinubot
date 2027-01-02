import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

/// The texts that are signed on the wire, as lane L02 states them.
public enum Wire {
  public static func request(
    method: String, path: String, bodyDigest: String, time: Millis, nonce: String,
    deviceId: String, epoch: Int?
  ) -> String {
    [
      "XINU1", method, path, bodyDigest, String(time), nonce, deviceId,
      epoch.map(String.init) ?? "",
    ].joined(separator: "\n")
  }

  public static func answer(nonce: String, status: Int, bodyDigest: String) -> String {
    ["XINU1R", nonce, String(status), bodyDigest].joined(separator: "\n")
  }

  /// What the daemon signs at a greeting: its own range, and its word on the range of this app.
  public static func hello(
    nonce: String, protocol range: ProtocolRange, refused: HelloAnswer.Refused?
  ) -> String {
    ["XINU1HELLO", nonce, String(range.min), String(range.max), refused?.rawValue ?? ""]
      .joined(separator: "\n")
  }

  /// The range is that of this device.
  public static func stream(
    challenge: String, epoch: Int, after: Int, protocol range: ProtocolRange
  ) -> String {
    [
      "XINU1WS", challenge, String(epoch), String(after), String(range.min), String(range.max),
    ].joined(separator: "\n")
  }

  public static func nonce() -> String {
    base64url(Data((0..<16).map { _ in UInt8.random(in: .min ... .max) }))
  }

  /// base64url of the SHA-256 of the key bytes; hexadecimal in the QR code.
  public static func keyId(_ publicKey: String) -> String? {
    bytes(ofBase64url: publicKey).map { base64url(sha256($0)) }
  }

  public static func keyHash(_ publicKey: String) -> String? {
    bytes(ofBase64url: publicKey).map { sha256Hex($0) }
  }

  /// The same six digits as on the Mac, from both public keys.
  public static func sixDigits(daemonPub: String, signPub: String) -> String? {
    guard let daemon = bytes(ofBase64url: daemonPub), let device = bytes(ofBase64url: signPub)
    else { return nil }
    let number = sha256(daemon + device).prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
    let digits = String(number % 1_000_000)
    return String(repeating: "0", count: 6 - digits.count) + digits
  }

  private static func sha256(_ data: Data) -> Data {
    let hex = Array(sha256Hex(data).utf8)
    return Data(
      stride(from: 0, to: hex.count, by: 2).compactMap {
        UInt8(String(decoding: hex[$0...($0 + 1)], as: UTF8.self), radix: 16)
      })
  }
}

/// Where a daemon is found.
public enum HostPlace: Codable, Hashable, Sendable {
  /// A name in the network, as a development daemon has one.
  case name(String)
  /// The key of the host, and the relays that lead to it (R-350).
  case link(LinkPlace)

  public static func == (a: HostPlace, b: HostPlace) -> Bool {
    switch (a, b) {
    case (.name(let a), .name(let b)): a == b
    case (.link(let a), .link(let b)): a == b
    default: false
    }
  }

  public func hash(into hasher: inout Hasher) {
    switch self {
    case .name(let name): hasher.combine(name)
    case .link(let place): hasher.combine(place.id)
    }
  }

  fileprivate var isSound: Bool {
    switch self {
    case .name(let name):
      guard let parts = URLComponents(string: "https://\(name)") else { return false }
      return parts.host?.isEmpty == false && parts.path.isEmpty && parts.query == nil
        && parts.user == nil && parts.fragment == nil
    case .link(let place):
      return LinkKeys.isPublicKey(place.id) && (1...4).contains(place.relays.count)
        && place.relays.allSatisfy { Self.isRelay($0.url) }
    }
  }

  private static func isRelay(_ url: String) -> Bool {
    #if DEBUG
      // The loopback carrier of the tests.
      if url.hasPrefix("loopback:") { return true }
    #endif
    guard let parts = URLComponents(string: url) else { return false }
    return parts.scheme == "https" && parts.host?.isEmpty == false && parts.user == nil
      && parts.query == nil && parts.fragment == nil
  }
}

/// What the QR code of Xinu Host holds. It names the host in one of the two ways.
public struct PairingCode: Codable, Sendable, Equatable {
  public let v: Int
  public let host: String?
  public let link: LinkPlace?
  public let daemonKeyHash: String
  public let code: String
  /// The signing key of Xinu Host, compressed. Xinu Host writes it here itself; no daemon has a say in it.
  public let hostSign: String?

  public init(
    v: Int = 1, _ place: HostPlace, daemonKeyHash: String, code: String, hostSign: String? = nil
  ) {
    self.v = v
    switch place {
    case .name(let name): (host, link) = (name, nil)
    case .link(let place): (host, link) = (nil, place)
    }
    self.daemonKeyHash = daemonKeyHash
    self.code = code
    self.hostSign = hostSign
  }

  public var place: HostPlace? {
    switch (host, link) {
    case (let name?, nil): .name(name)
    case (nil, let place?): .link(place)
    default: nil
    }
  }

  /// Nil for anything that is not a pairing code, addresses and links included.
  public init?(scanned text: String) {
    guard text.utf8.count <= 1024,
      let code = try? JSONDecoder().decode(PairingCode.self, from: Data(text.utf8)),
      code.v == 1, bytes(ofBase64url: code.code)?.count == 16, code.place?.isSound == true,
      code.hostSign == nil || code.hostSignPub != nil
    else { return nil }
    self = code
  }

  /// The key in the form that every other key has.
  public var hostSignPub: String? {
    hostSign.flatMap(bytes(ofBase64url:)).flatMap {
      try? P256.Signing.PublicKey(compressedRepresentation: $0)
    }.map { base64url($0.x963Representation) }
  }

  /// The hash travels as hexadecimal or as base64url.
  public func names(_ daemonPub: String) -> Bool {
    daemonKeyHash == Wire.keyHash(daemonPub) || daemonKeyHash == Wire.keyId(daemonPub)
  }
}

/// The text of a proof that the daemon signed when it wrote a ledger line.
public func proofText(_ entry: ClientEntry) throws -> String {
  try canonicalJson(
    .object([
      "v": .integer(1), "kind": .string(entry.kind.rawValue), "id": .string(entry.id),
      "refs": .array(entry.refs.map(JSONValue.string)),
    ]))
}
