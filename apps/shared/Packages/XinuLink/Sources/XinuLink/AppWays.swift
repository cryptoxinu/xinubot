import Foundation
import LinkCore
import LinkReal
import XinuProtocol
import XinuSync
import XinuVerify

/// The ways that the apps have to a host: the link, and for development a name on this machine or in its network.
public enum AppWays {
  public static let standard = standard(UploadCarrier())

  /// `uploads` carries files to a host with a name also while the app is away. Nothing does that over the link.
  public static func standard(_ uploads: UploadCarrier) -> Ways {
    { place, secret in
      switch place {
      case .link(let place):
        guard let secret, let carrier = carrier(to: place) else { return nil }
        return LinkTransport(
          to: place, secret: secret, carrier: carrier, others: RealCarrier.freeRelays)
      case .name(let host):
        #if DEBUG
          return URLSessionTransport(host: host, carrier: uploads)
        #else
          // Until the link is in the build, the daemon of a release has its port, and its code names it.
          return RealCarrier.isBuilt ? nil : URLSessionTransport(host: host, carrier: uploads)
        #endif
      }
    }
  }

  /// This build has the library of the link.
  public static var hasLink: Bool { RealCarrier.isBuilt }

  /// Where a Mac that shows its code can be called.
  public static let offered: @Sendable (Data) async throws -> any OfferPlace = { secret in
    guard RealCarrier.isBuilt else { throw OfferFailure.notBuilt }
    return try await CalledPlace(
      secret: secret, carrier: RealCarrier.make(), relays: RealCarrier.freeRelays)
  }

  private static func carrier(to place: LinkPlace) -> (any LinkCarrier)? {
    #if DEBUG
      if place.relays.allSatisfy({ LoopbackCarrier.port(of: $0) != nil }) {
        return LoopbackCarrier()
      }
    #endif
    return try? RealCarrier.make()
  }
}
