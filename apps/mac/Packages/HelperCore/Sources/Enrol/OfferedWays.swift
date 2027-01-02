import Synchronization
import XinuProtocol

/// The way to each new Mac whose offer an approving device has signed (R-519): it shows a code and scans none, so this Mac
/// goes to it. Each is given out once, and never after its offer has run out.
final class OfferedWays: Sendable {
  /// The daemon takes no offer that lives longer.
  static let longest = 120_000
  /// The offers whose way was given out, by id, each until it runs out.
  private let taken = Mutex<[String: Int]>([:])

  /// Only for an offer that `Enrolment.check` has just let pass.
  func take(_ offer: PairingOffer, now: Int) -> OfferedLink? {
    taken.withLock { taken in
      taken = taken.filter { $0.value > now }
      guard let link = offer.link, taken[offer.offerId] == nil, offer.issuedAt <= now,
        offer.expiresAt > now, offer.expiresAt - offer.issuedAt <= Self.longest
      else { return nil }
      taken[offer.offerId] = offer.expiresAt
      return link
    }
  }
}
