import Foundation
import XinuProtocol

/// What tells this network from every other one, the best first (R-628). A kind of its own goes into the mark, so one kind
/// never passes for another.
public enum NetworkProof: Sendable, Equatable {
  /// The hardware address of the default router.
  case hardware(String)
  /// The router's own link-local address of IPv6, which is made of its hardware address or by chance.
  case address(String)
  /// The networks of IPv6 that the home made for itself by chance, and the address of the router.
  case ownNetworks([String], router: String)
  /// Nothing tells it from another one. It is itself for as long as the connection does not break.
  case connection(String)

  var rank: Int {
    switch self {
    case .hardware: 0
    case .address: 1
    case .ownNetworks: 2
    case .connection: 3
    }
  }

  /// It is good for the present connection alone, so the owner is asked again after it (R-628, point 9).
  var isPassing: Bool {
    if case .connection = self { true } else { false }
  }

  /// What the mark is made of. No word changes from here on, or each home would be a strange one.
  func words(subnet: String?) -> [String] {
    let subnet = subnet ?? ""
    switch self {
    // No prefix of IPv6 is in it: the one of a provider is another one tomorrow, and those that a home gives itself come and
    // go with a speaker that is a border router of Thread. Each time the owner would be asked about their own home.
    case .hardware(let router): return ["network 1", router.lowercased(), subnet]
    case .address(let router): return ["network 2", router, subnet]
    case .ownNetworks(let own, let router): return ["network 3", router, subnet] + own.sorted()
    case .connection(let id): return ["network 4", id]
    }
  }
}

/// How this Mac is connected now, with everything that could say to which network.
struct Connection: Sendable, Equatable {
  /// Where it stands. With another one of these it is another connection.
  struct Place: Sendable, Equatable {
    var interface: String
    var link: NetworkMark.Link
    var router: NetworkAddress
    var subnet: String?
    /// The address of this Mac in that subnet.
    var own: String?
  }
  var place: Place
  /// The hardware address of the router, as the neighbour that answered.
  var neighbour: [UInt8]?
  /// The same, as the system noted it when the connection came up.
  var noted: [UInt8]?
  /// The link-local routers of IPv6 that a default route names here.
  var routers: [NetworkAddress] = []
  /// The networks of IPv6 on the link, as bytes with their size.
  var networks: [NetworkInterface.Own] = []
  /// Set by the book, and only while somebody watches whether the connection breaks.
  var id: String?
  var prefixes: [String] = []
  var waysOut: [String]?
  var home: HomeFacts?

  func facts(_ proof: NetworkProof, since: Date) -> NetworkFacts {
    NetworkFacts(
      proof: proof, subnet: place.subnet, prefixes: prefixes, link: place.link, since: since,
      waysOut: waysOut, home: home)
  }
}

/// The ways to know a network again. Each looks at the same connection and says nil when it cannot tell.
enum NetworkWays {
  typealias Way = @Sendable (Connection) -> NetworkProof?
  static let all: [Way] = [neighbour, noted, address, ownNetworks, connection]

  static func best(_ connection: Connection) -> NetworkProof? {
    for way in all { if let proof = way(connection) { return proof } }
    return nil
  }

  static let neighbour: Way = { hardware($0.neighbour) }
  /// The same fact from another place of the system, so the same mark.
  static let noted: Way = { hardware($0.noted) }

  static let address: Way = { connection in
    // Of two routers neither is the one of the home, and the mark would follow whichever is up.
    guard connection.routers.count == 1, let router = connection.routers.first, isOneOfAKind(router)
    else { return nil }
    return .address(router.text)
  }

  static let ownNetworks: Way = { connection in
    let own = connection.networks.filter { isOneOfAKind(network: $0) }.map(\.network)
    return own.isEmpty
      ? nil : .ownNetworks(Array(Set(own)).sorted(), router: connection.place.router.text)
  }

  static let connection: Way = { $0.id.map(NetworkProof.connection) }

  private static func hardware(_ bytes: [UInt8]?) -> NetworkProof? {
    guard let bytes, isOneOfAKind(hardware: bytes) else { return nil }
    return .hardware(
      bytes.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined(separator: ":"))
  }

  /// Zeros stand for one that the system does not say. A group is no device, and routers that stand in for each other share
  /// an address that is the same in every network which has such a pair (VRRP, HSRP and GLBP).
  static func isOneOfAKind(hardware bytes: [UInt8]) -> Bool {
    guard bytes.count == 6, bytes[0] & 1 == 0, bytes.dropFirst().contains(where: { $0 != 0 })
    else { return false }
    let shared: [[UInt8]] = [
      [0, 0, 0x5e, 0, 1], [0, 0, 0x5e, 0, 2], [0, 0, 0x0c, 0x07, 0xac], [0, 0x07, 0xb4, 0],
    ]
    if shared.contains(where: { bytes.starts(with: $0) }) { return false }
    // HSRP in its second version, and for IPv6: half of the fifth byte belongs to the number of the pair.
    let half = bytes[4] & 0xf0
    return !(bytes.starts(with: [0, 0, 0x0c, 0x9f]) && half == 0xf0)
      && !(bytes.starts(with: [0, 0x05, 0x73, 0xa0]) && half == 0)
  }

  /// `fe80::1` is the router of a great many homes: somebody typed it. One by chance has bytes everywhere.
  static func isOneOfAKind(_ router: NetworkAddress) -> Bool {
    guard router.isLinkLocal else { return false }
    let id = Array(router.bytes.suffix(8))
    // Made of a hardware address: then that one decides.
    if id[3] == 0xff, id[4] == 0xfe {
      return isOneOfAKind(hardware: [id[0] ^ 2, id[1], id[2], id[5], id[6], id[7]])
    }
    return id.prefix(4).filter { $0 != 0 }.count >= 2 && Set(id).count >= 4
  }

  /// The five bytes behind `fd` are there to be made by chance, and some makers and people write `fd00::` or `fdaa:aaaa:…`.
  static func isOneOfAKind(network: NetworkInterface.Own) -> Bool {
    let bytes = network.address.bytes
    guard bytes.count == 16, bytes[0] == 0xfd, network.bits == 64 else { return false }
    let chance = bytes[1...5]
    return chance.filter { $0 != 0 }.count >= 3 && Set(chance).count >= 3
  }
}

/// Which connection this is, and what was the best that told it from others. Nothing of it outlives Xinu Host, so after a
/// start the last way asks the owner again.
struct ConnectionBook {
  /// The router answers a moment after the connection is up. Until then a weaker way does not count, or the owner would be
  /// asked about a network that is known a second later.
  static let patience: Double = 10

  private struct Entry {
    var place: Connection.Place
    var id: String
    var since: Date
    /// By the clock that nobody sets.
    var from: Double
    var proof: NetworkProof?
  }
  private var now: Entry?
  private let makeID: @Sendable () -> String

  init(makeID: @escaping @Sendable () -> String = { UUID().uuidString }) { self.makeID = makeID }

  /// In how many seconds somebody has to look again, though nothing changes.
  private(set) var again: Double?

  /// `isWatched`: false when the system does not say whether the connection broke. Then the last way is not there, and what
  /// was known a moment ago does not count.
  mutating func look(
    _ found: Connection?, isWatched: Bool, hasBroken: Bool, at date: Date, seconds: Double
  ) -> NetworkFacts? {
    again = nil
    guard var found else {
      now = nil
      return nil
    }
    if hasBroken || now?.place != found.place { now = nil }
    var entry =
      now ?? Entry(place: found.place, id: makeID(), since: date, from: seconds, proof: nil)
    // What broke while nobody watched, nobody says later.
    if !isWatched { entry.id = makeID() }
    found.id = isWatched ? entry.id : nil
    var proof = NetworkWays.best(found)
    if let known = entry.proof {
      if isWatched, proof.map({ $0.rank > known.rank }) ?? true {
        // The same connection, and the system has only forgotten who answered.
        proof = known
      } else if let new = proof, new.rank == known.rank, new != known {
        // Another router with the same address: another network, without a word that this one broke.
        entry = Entry(place: found.place, id: makeID(), since: date, from: seconds, proof: nil)
      }
    }
    let left = entry.from + Self.patience - seconds
    if let new = proof, new.rank > 0, entry.proof == nil, left > 0 {
      again = left
      now = entry
      return nil
    }
    entry.proof = proof
    now = entry
    return proof.map { found.facts($0, since: entry.since) }
  }
}
