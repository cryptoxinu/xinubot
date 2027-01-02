import CryptoKit
import Foundation
import XinuSigning

extension Data {
  var base64urlText: String { base64url(self) }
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
