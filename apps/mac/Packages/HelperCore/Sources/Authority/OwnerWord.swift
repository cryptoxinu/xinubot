import XinuProtocol
import XinuSigning

extension HelperState {
  /// The body, when an active key of a device that is still here has signed it, for now, and for the first time.
  mutating func take(
    _ signed: OwnerSigned, _ kind: SignedKind, for operation: String, now: Int
  ) throws -> OwnerBody {
    guard let key = try? AuthorityVerifier.key(signed.keyId, self),
      verifySignature(signed.body, signed.signature, key.pub),
      case .owner(let body)? = try? parseSignedBody(signed.body, expected: [kind]),
      let about = Self.common(body), about.deviceId == key.deviceId
    else { throw PlaceFault.notSigned }
    let name = "\(signed.keyId) \(about.nonce)"
    guard about.epoch == epoch, used[name] == nil else { throw PlaceFault.notSigned }
    // It is the owner's, and nobody has done wrong.
    guard about.expiresAt > now else { throw PlaceFault.signatureLate }
    used[name] = .init(
      expiresAt: about.expiresAt, digest: sha256Hex(signed.body), operation: operation)
    return body
  }
  private static func common(_ body: OwnerBody) -> (
    deviceId: String, epoch: Int, expiresAt: Int, nonce: String
  )? {
    switch body {
    case .release(let b): (b.deviceId, b.epoch, b.expiresAt, b.nonce)
    case .rollback(let b): (b.deviceId, b.epoch, b.expiresAt, b.nonce)
    case .restore(let b): (b.deviceId, b.epoch, b.expiresAt, b.nonce)
    default: nil
    }
  }
}
