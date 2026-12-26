import CryptoKit
import Foundation
import HelperCore
import XinuProtocol

/// What tells one network from another, and how one leaves it. The daemon gets a hash of it, and `waysOut` goes to
/// `xinu-house` alone, which refuses these addresses. None of it is ever written to a log.
public struct NetworkFacts: Sendable, Equatable {
  /// The hardware address of the default router.
  public var router: String
  /// The subnet of IPv4 on the physical interface, if it has one.
  public var subnet: String?
  /// The prefixes of IPv6 that are on the link there.
  public var prefixes: [String]
  public var link: NetworkMark.Link
  public var since: Date
  /// The address of every router that a default route names, on any interface and of both families. A link-local one has its
  /// interface behind it: `fe80::1%en0`. Nil when that could not be read whole.
  public var waysOut: [String]?
  public var home: HomeFacts?
  public init(
    router: String, subnet: String?, prefixes: [String], link: NetworkMark.Link, since: Date,
    waysOut: [String]?, home: HomeFacts? = nil
  ) {
    self.router = router
    self.subnet = subnet
    self.prefixes = prefixes
    self.link = link
    self.since = since
    self.waysOut = waysOut
    self.home = home
  }
}

/// What `xinu-house` may reach of this network: private networks alone, on the interface that stands in it. It goes to that
/// program over the private channel and to nobody else, and into no log.
public struct HomeFacts: Sendable, Equatable {
  /// More of either than any home has.
  static let most = 16
  public struct Route: Sendable, Hashable {
    public var prefix: String
    /// A neighbour, with the interface behind it.
    public var router: String
  }
  public var interface: String
  /// The addresses of this Mac there: the private one of IPv4, and the link-local one with its interface.
  public var v4: String?
  public var v6: String?
  public var prefixes: [String]
  /// The networks behind a router of the home, as one of Thread announces them.
  public var routes: [Route]
}

/// How this Mac is connected, as the system knows it.
public protocol NetworkReading: Sendable {
  /// Nil without a connection.
  func facts() -> NetworkFacts?
  /// Each time that something about it has changed. Several changes at once may come as one.
  func changes() -> AsyncStream<Void>
}

/// For a build that cannot start the house: there is no network then that somebody could call home.
public struct NoNetwork: NetworkReading {
  public init() {}
  public func facts() -> NetworkFacts? { nil }
  public func changes() -> AsyncStream<Void> { AsyncStream { $0.finish() } }
}

/// The mark of the network this Mac stands in, and who is told when it is another one (R-464).
public actor NetworkWatch {
  /// A connection that comes up says several things one after the other. The daemon hears of a change within 5 seconds.
  static let settles: Double = 2
  /// Before it is said again to a daemon that did not answer.
  static let rest: Double = 5

  private let network: any NetworkReading
  private let key: @Sendable () throws -> Data
  private let clock: any HostClock
  /// False when there is no daemon to tell. The next one is told when it greets.
  private var teller: (@Sendable (NetworkSeen) async throws -> Bool)?
  private var leaver: @Sendable ([String]?) async -> Void = { _ in }
  private var watching: Task<Void, Never>?
  private var telling: Task<Void, Never>?
  private var isDue = false
  /// What the daemon that runs now was told last. Without it nothing was said to that one.
  private var told: Told?
  private struct Told: Equatable { var mark: String? }
  /// How many daemons there were. What an earlier one was told, this one does not know.
  private var daemons = 0

  public init(
    _ network: any NetworkReading, key: @escaping @Sendable () throws -> Data, clock: any HostClock
  ) {
    self.network = network
    self.key = key
    self.clock = clock
  }

  /// Nil also while the Keychain is locked: nobody can say then which network this is.
  public func mark() -> NetworkMark? {
    guard let facts = network.facts(), let key = try? key() else { return nil }
    return NetworkMark(
      mark: Self.mark(of: facts, key: key), link: facts.link, since: facts.since.millis)
  }

  /// Of the prefixes only those count that the home gave itself (fc00::/7). One that comes from the provider can be
  /// another one tomorrow, and the home would be a strange network then.
  static func mark(of facts: NetworkFacts, key: Data) -> String {
    let own = facts.prefixes.map { $0.lowercased() }.filter {
      $0.hasPrefix("fc") || $0.hasPrefix("fd")
    }
    let text = (["network 1", facts.router.lowercased(), facts.subnet ?? ""] + own.sorted())
      .joined(separator: "\n")
    let code = HMAC<SHA256>.authenticationCode(
      for: Data(text.utf8), using: SymmetricKey(data: key))
    return base64url(Data(code))
  }

  /// Who hears of the ways out: once when this begins, and at each change at once, one after the other. An address that is
  /// to be refused waits for nothing to settle.
  func leaves(_ leaver: @escaping @Sendable ([String]?) async -> Void) { self.leaver = leaver }

  func begin(_ teller: @escaping @Sendable (NetworkSeen) async throws -> Bool) async {
    self.teller = teller
    guard watching == nil else { return }
    let (changes, network, leaver) = (network.changes(), network, leaver)
    // Before the first change is looked at, so that an older word never comes after a newer one.
    await leaver(network.facts()?.waysOut)
    watching = Task {
      for await _ in changes {
        await leaver(network.facts()?.waysOut)
        Task {
          guard (try? await self.clock.sleep(seconds: Self.settles)) != nil else { return }
          self.tell()
        }
      }
    }
  }

  /// A daemon has just begun, and knows nothing yet.
  func greeted() {
    told = nil
    daemons += 1
    tell()
  }

  /// One call at a time, and always how it is when it goes out.
  private func tell() {
    guard let teller else { return }
    isDue = true
    guard telling == nil else { return }
    telling = Task {
      while self.isDue {
        self.isDue = false
        let (mark, daemon) = (self.mark(), self.daemons)
        let now = Told(mark: mark?.mark)
        guard now != self.told else { continue }
        do {
          guard try await teller(NetworkSeen(mark: mark)) else { continue }
          if daemon == self.daemons { self.told = now }
        } catch {
          guard (try? await self.clock.sleep(seconds: Self.rest)) != nil else { break }
          self.isDue = true
        }
      }
      self.telling = nil
    }
  }
}
