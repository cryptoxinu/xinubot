import CryptoKit
import Foundation
import XinuSigning

extension Data {
  var base64urlText: String { base64url(self) }
}

/// The id of a key: base64url of the SHA-256 of its public bytes. Nil when they are not a key's.
public func keyId(of publicKey: String) -> String? {
  guard let point = bytes(ofBase64url: publicKey), point.count == 65,
    (try? P256.Signing.PublicKey(x963Representation: point)) != nil
  else { return nil }
  return base64url(Data(SHA256.hash(data: point)))
}

/// The hash by which a new device knows the daemon's key.
public func daemonKeyHash(of publicKey: String) -> String {
  sha256Hex(bytes(ofBase64url: publicKey) ?? Data())
}

/// Both screens show these: the first 8 bytes of SHA-256(daemon key, device key), modulo a million.
public func sixDigits(daemonPub: String, signPub: String) -> String? {
  guard let daemon = bytes(ofBase64url: daemonPub), let device = bytes(ofBase64url: signPub),
    daemon.count == 65, device.count == 65
  else { return nil }
  let number = SHA256.hash(data: daemon + device).prefix(8).reduce(UInt64(0)) {
    $0 << 8 | UInt64($1)
  }
  let digits = String(number % 1_000_000)
  return String(repeating: "0", count: 6 - digits.count) + digits
}
