import Foundation
import LinkCore
import LinkReal
import XinuProtocol
import XinuSync

/// Where the host finds a Mac that shows its code: one endpoint with the link key of that Mac, open for as long as the
/// code is.
struct CalledPlace: OfferPlace {
  /// What a caller may take for its handshake. The host tries once, and somebody else must not take its turn.
  private static let handshake = LinkLimits.dial

  let link: OfferedLink
  private let endpoint: any LinkEndpoint
  private let clock: any Clock<Duration>

  /// `relays`: those that everybody may use. The one that comes first carries the call where there is no direct way.
  init(
    secret: Data, carrier: any LinkCarrier, relays: [String],
    clock: any Clock<Duration> = ContinuousClock()
  ) async throws {
    let first = relays.first.map { LinkRelay(kind: .free, url: $0) }
    endpoint = try await carrier.endpoint(secret: secret, relay: first, accepts: true)
    link = OfferedLink(
      id: endpoint.id, relays: first.map { [OfferedRelay(kind: .free, url: $0.url)] } ?? [])
    self.clock = clock
  }

  func next() async -> (any Transport)? {
    while let call = await endpoint.next() {
      let answered = try? await limited(
        Self.handshake, clock, late: { $0.close(.done) }, { try await call.answer() })
      if let answered { return CalledTransport(answered, clock: clock) }
      call.drop()
      if Task.isCancelled { return nil }
    }
    return nil
  }

  func close() { endpoint.close() }
}

/// The way back over a connection that the other side opened. It is used for the few questions of a pairing, and nothing
/// else is ever asked over it.
final class CalledTransport: Transport {
  private let connection: any LinkConnection
  private let clock: any Clock<Duration>

  init(_ connection: any LinkConnection, clock: any Clock<Duration>) {
    self.connection = connection
    self.clock = clock
  }

  deinit { connection.close(.done) }

  let path = PathState.open
  var pathChanges: AsyncStream<PathState> { AsyncStream { $0.finish() } }

  func send(_ request: WireRequest) async throws -> WireAnswer {
    do {
      let connection = connection
      let stream = try await limited(
        LinkLimits.dial, clock, late: { $0.abort(.cut) }, { try await connection.open() })
      let http = HttpStream(stream: stream, pulse: Pulse())
      return try await withTaskCancellationHandler {
        defer { stream.abort(.done) }
        return try await http.watched(LinkTransport.patience, clock) {
          try await http.exchange(request)
        }
      } onCancel: {
        stream.abort(.cut)
      }
    } catch LinkError.noDaemon {
      return WireAnswer(status: 503, headers: [:], body: Data())
    } catch is LinkError { throw TransportError.hostSilent }
  }

  func open(_ request: WireRequest) async throws -> any Socket { throw TransportError.hostSilent }

  func close() { connection.close(.done) }
}
