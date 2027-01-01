import XinuProtocol

/// Which relays lead to the host, and which of them the owner wants (R-353).
public struct LinkPlan: Codable, Sendable, Equatable {
  public var choice: LinkChoice
  public var relays: [LinkRelay]

  public init(choice: LinkChoice = .auto, relays: [LinkRelay]) {
    self.choice = choice
    self.relays = relays
  }

  /// The relays that may carry something, the one to try first in front. A choice without its relay leaves every other,
  /// since a device without any way could not even be told of a better one.
  public var ways: [LinkRelay] {
    let own = relays.filter { $0.kind == .own }
    let free = relays.filter { $0.kind == .free }
    return switch choice {
    case .own where !own.isEmpty: own
    case .free where !free.isEmpty: free
    default: free + own
    }
  }

  /// This plan with one relay alone, for a try. Nil where there is none of that kind.
  public func only(_ kind: LinkRelay.Kind) -> LinkPlan? {
    let relays = relays.filter { $0.kind == kind }
    return relays.isEmpty ? nil : LinkPlan(choice: kind == .own ? .own : .free, relays: relays)
  }
}

/// What carries the bytes now, as the connection itself says.
public enum LinkWay: Sendable, Equatable { case direct, own, free, none }

/// A way to the host that can take one relay or another.
public protocol RelayedTransport: Transport {
  /// The paired daemon's signing key for checks made on a candidate connection.
  func pinDaemon(_ publicKey: String)
  var way: LinkWay { get }
  /// The present one, then each change.
  var wayChanges: AsyncStream<LinkWay> { get }
  /// From now on. What is open stays until another way that fits has answered.
  func follow(_ plan: LinkPlan)
  /// Another way to the same host by this plan. It shares nothing with this one, and whoever asked for it closes it.
  func apart(_ plan: LinkPlan) -> any Transport
}

/// A fresh signed greeting on one candidate stream, without dialling the transport again.
public func checkLinkGreeting(
  pinned: String?, send: (WireRequest) async throws -> WireAnswer
) async throws {
  let answer = try await Daemon.greeting(send)
  if let pinned, answer.daemonPub != pinned { throw DaemonError.notVerified }
}
