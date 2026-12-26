import Synchronization
import XinuProtocol

/// The way to each new Mac whose offer an approving device has signed (R-519): it shows a code and scans none, so this Mac
/// goes to it. Each is given out once, and never after its offer has run out.
public final class OfferedWays: Sendable {
  private struct Way {
    /// Nil once it was given out.
    var link: OfferedLink?
    let until: Int
  }
  /// The daemon takes no offer that lives longer.
  static let longest = 120_000
  /// By the id of the offer.
  private let ways = Mutex<[String: Way]>([:])

  /// Only for an offer that `Enrolment` has just taken. Said again, it is no second one.
  func note(_ offer: PairingOffer, now: Int) {
    ways.withLock { ways in
      ways = ways.filter { $0.value.until > now }
      guard let link = offer.link, ways[offer.offerId] == nil, offer.issuedAt <= now,
        offer.expiresAt > now, offer.expiresAt - offer.issuedAt <= Self.longest
      else { return }
      ways[offer.offerId] = Way(link: link, until: offer.expiresAt)
    }
  }

  func take(_ offerId: String, now: Int) -> OfferedLink? {
    ways.withLock { ways in
      guard let way = ways[offerId], way.until > now else { return nil }
      ways[offerId]?.link = nil
      return way.link
    }
  }
}
