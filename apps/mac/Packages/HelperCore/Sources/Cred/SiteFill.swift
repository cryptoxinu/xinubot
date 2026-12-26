import Foundation
import XinuProtocol
import XinuSigning

/// The owner's signature for one login into one page (`site_fill`). That it counts once needs no list: its token is that
/// of one stage, and a stage is given out once.
enum SiteFill {
  static func check(_ signed: OwnerSigned, _ state: HelperState, now: Date) throws -> OwnerSiteFill
  {
    let fill = try check(signed, state)
    guard fill.expiresAt > now.millis else {
      throw HelperFailure(.approvalExpired, "the signature has expired")
    }
    return fill
  }

  /// Without its time: a code is typed after it.
  @discardableResult
  static func check(_ signed: OwnerSigned, _ state: HelperState) throws -> OwnerSiteFill {
    let key = try AuthorityVerifier.key(signed.keyId, state)
    guard verifySignature(signed.body, signed.signature, key.pub) else {
      throw HelperFailure(.badSignature, "the signature does not check")
    }
    guard
      case .owner(.siteFill(let fill))? = try? parseSignedBody(signed.body, expected: [.siteFill]),
      fill.deviceId == key.deviceId
    else { throw HelperFailure(.approvalMismatch, "the signature is for something else") }
    guard fill.epoch == state.epoch else { throw AuthorityVerifier.stale }
    return fill
  }
}
