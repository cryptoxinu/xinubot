#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// The place of a Mac that shows its code, without a network: a test puts in who calls.
  public final class FakePlace: OfferPlace {
    public let link: OfferedLink
    private let calls: AsyncStream<any Transport>
    private let ring: AsyncStream<any Transport>.Continuation

    public init(secret: Data, called first: [any Transport] = []) {
      link = OfferedLink(
        id: LinkKeys.publicKey(of: secret) ?? "",
        relays: [OfferedRelay(kind: .free, url: "https://relay.example.net/")])
      (calls, ring) = AsyncStream.makeStream()
      for one in first { ring.yield(one) }
    }

    public func call(_ way: any Transport) { ring.yield(way) }

    public func next() async -> (any Transport)? {
      for await call in calls { return call }
      return nil
    }

    public func close() { ring.finish() }
  }
#endif
