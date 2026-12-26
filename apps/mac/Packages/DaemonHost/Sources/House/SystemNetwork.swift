import Darwin
import Foundation
import Synchronization
import SystemConfiguration
import XinuProtocol

/// One interface of this Mac.
struct NetworkInterface: Equatable, Sendable {
  struct Own: Equatable, Sendable {
    var address: NetworkAddress
    var bits: Int
    var network: String { "\(NetworkAddress.text(address.network(bits)))/\(bits)" }
    /// What a home may give out itself, as `address.ts` has it: of IPv6 networks of 64 bits alone.
    var isPrivate: Bool {
      let bytes = address.bytes
      guard address.isV4 else { return bytes[0] & 0xfe == 0xfc && bits == 64 }
      switch bytes[0] {
      case 10: return bits >= 8
      case 172: return bytes[1] & 0xf0 == 16 && bits >= 12
      case 192: return bytes[1] == 168 && bits >= 16
      default: return false
      }
    }
  }
  var name: String
  /// Nil for one that is neither Wi-Fi nor Ethernet, such as a tunnel.
  var link: NetworkMark.Link?
  var own: [Own] = []
}

/// The network of this Mac by the system's own table of routes. It only reads what the system holds already: it sends
/// nothing, so macOS asks the owner nothing. Without all of it there is no network, and the house stands still.
public final class SystemNetwork: NetworkReading {
  /// The system says here that something has changed. Below zero when it does not, and what was true once is nothing then.
  private let changing: Int32
  private let first = Mutex<NetworkFacts?>(nil)

  public init() {
    changing = socket(PF_ROUTE, SOCK_RAW, 0)
    guard changing >= 0 else { return }
    _ = fcntl(changing, F_SETFD, FD_CLOEXEC)
    _ = fcntl(changing, F_SETFL, O_NONBLOCK)
  }
  deinit { if changing >= 0 { close(changing) } }

  public func facts() -> NetworkFacts? {
    let read = changing < 0 ? nil : Self.read()
    return first.withLock { first in
      guard let read else {
        first = nil
        return nil
      }
      var facts = read
      // The same router on the same interface: it is the same connection.
      if let first, first.router == facts.router, first.home?.interface == facts.home?.interface,
        first.subnet == facts.subnet, first.link == facts.link
      {
        facts.since = first.since
      }
      first = facts
      return facts
    }
  }

  /// The system also says each time that a neighbour comes or goes. Only what makes the facts others counts.
  public func changes() -> AsyncStream<Void> {
    let changing = changing
    guard changing >= 0 else { return AsyncStream { $0.finish() } }
    return AsyncStream(bufferingPolicy: .bufferingNewest(1)) { stream in
      let source = DispatchSource.makeReadSource(
        fileDescriptor: changing, queue: DispatchQueue(label: "xinu.network"))
      let last = Mutex(facts())
      source.setEventHandler { [self] in
        var room = [UInt8](repeating: 0, count: 4096)
        // What was lost for want of room has changed something as well.
        while Darwin.read(changing, &room, room.count) > 0 || errno == ENOBUFS || errno == EINTR {}
        let now = facts()
        let isNew = last.withLock { last in
          defer { last = now }
          return last != now
        }
        if isNew { stream.yield() }
      }
      stream.onTermination = { _ in source.cancel() }
      source.activate()
    }
  }

  private static func read() -> NetworkFacts? {
    guard let routes = RouteTable.read(), let interfaces = interfaces() else { return nil }
    return facts(routes, interfaces, since: .now)
  }

  /// Which connection this Mac has, whatever a VPN lays over it: the default route of Wi-Fi or Ethernet.
  static func facts(
    _ routes: [RouteEntry], _ interfaces: [Int: NetworkInterface], since: Date
  ) -> NetworkFacts? {
    let ways = routes.compactMap { route -> (RouteEntry, NetworkAddress)? in
      guard route.isWay, route.bits == 0, case .address(let router) = route.gateway,
        interfaces[route.interface]?.link != nil
      else { return nil }
      return (route, router)
    }
    func rank(_ route: RouteEntry) -> (Int, Int, Int) {
      // A VPN leaves the older kind to its interface alone, and the mark has to stay the one of the same router.
      (route.destination.isV4 ? 0 : 1, route.isScoped ? 1 : 0, route.interface)
    }
    guard let (way, router) = ways.min(by: { rank($0.0) < rank($1.0) }),
      let on = interfaces[way.interface], let link = on.link,
      let hardware = hardware(of: router, on: way.interface, routes)
    else { return nil }
    // Of several addresses the one that the router is a neighbour of.
    let older = on.own.filter(\.address.isV4)
    let mine =
      older.first { router.isV4 && $0.address.network($0.bits) == router.network($0.bits) }
      ?? older.first
    let prefixes = on.own.filter { !$0.address.isV4 && !$0.address.isLinkLocal && $0.bits < 128 }
    return NetworkFacts(
      router: hardware, subnet: mine?.network, prefixes: unique(prefixes.map(\.network)),
      link: link, since: since, waysOut: waysOut(routes, interfaces),
      home: home(routes, on, way.interface, mine))
  }

  /// As a neighbour told it. Zeros stand for one that the system does not say.
  private static func hardware(
    of router: NetworkAddress, on interface: Int, _ routes: [RouteEntry]
  ) -> String? {
    for route in routes where route.interface == interface && route.destination == router {
      guard route.bits == router.bytes.count * 8, case .hardware(let bytes) = route.gateway,
        bytes.dropFirst().contains(where: { $0 != 0 })
      else { continue }
      return bytes.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined(separator: ":")
    }
    return nil
  }

  /// Every router that a default route names, on any interface. A VPN lays two halves or more over the default one.
  private static func waysOut(
    _ routes: [RouteEntry], _ interfaces: [Int: NetworkInterface]
  ) -> [String]? {
    var all: [String] = []
    for route in routes where route.isWay && route.bits < 8 {
      guard case .address(let router) = route.gateway else { continue }
      guard router.isLinkLocal else {
        all.append(router.text)
        continue
      }
      guard let on = interfaces[router.scope ?? route.interface] else { return nil }
      all.append("\(router.text)%\(on.name)")
    }
    return unique(all)
  }

  private static func home(
    _ routes: [RouteEntry], _ on: NetworkInterface, _ interface: Int, _ mine: NetworkInterface.Own?
  ) -> HomeFacts? {
    let v4 = mine.flatMap { $0.isPrivate ? $0.address.text : nil }
    let v6 = on.own.first { $0.address.isLinkLocal }.map { "\($0.address.text)%\(on.name)" }
    guard v4 != nil || v6 != nil else { return nil }
    // A border router of Thread says that a network lies behind it (R-614).
    let behind = routes.compactMap { route -> HomeFacts.Route? in
      let network = NetworkInterface.Own(address: route.destination, bits: route.bits)
      guard route.isWay, route.interface == interface, !route.destination.isV4, network.isPrivate,
        case .address(let router) = route.gateway, router.isLinkLocal,
        router.scope ?? interface == interface
      else { return nil }
      return .init(prefix: network.network, router: "\(router.text)%\(on.name)")
    }
    return HomeFacts(
      interface: on.name, v4: v4, v6: v6,
      prefixes: Array(unique(on.own.filter(\.isPrivate).map(\.network)).prefix(HomeFacts.most)),
      routes: Array(unique(behind).prefix(HomeFacts.most)))
  }

  private static func unique<T: Hashable>(_ all: [T]) -> [T] {
    var seen: Set<T> = []
    return all.filter { seen.insert($0).inserted }
  }

  /// By their numbers. Nil when the system does not name them.
  static func interfaces() -> [Int: NetworkInterface]? {
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0 else { return nil }
    defer { freeifaddrs(head) }
    let links = links()
    var all: [Int: NetworkInterface] = [:]
    var next = head
    while let one = next?.pointee {
      next = one.ifa_next
      let index = Int(if_nametoindex(one.ifa_name))
      guard index != 0 else { continue }
      let name = String(cString: one.ifa_name)
      var face = all[index] ?? NetworkInterface(name: name, link: links[name])
      if let own = own(one) { face.own.append(own) }
      all[index] = face
    }
    return all
  }

  private static func own(_ one: ifaddrs) -> NetworkInterface.Own? {
    guard let address = one.ifa_addr, let mask = one.ifa_netmask else { return nil }
    func bytes(_ from: UnsafeMutablePointer<sockaddr>, _ at: Int, _ size: Int) -> [UInt8] {
      Array(UnsafeRawBufferPointer(start: UnsafeRawPointer(from) + at, count: size))
    }
    let (at, size): (Int, Int)
    switch Int32(address.pointee.sa_family) {
    case AF_INET: (at, size) = (4, 4)
    case AF_INET6: (at, size) = (8, 16)
    default: return nil
    }
    // A mask without the zeros at its end is shorter than an address.
    let there = min(max(Int(mask.pointee.sa_len) - at, 0), size)
    guard let bits = RouteTable.ones(bytes(mask, at, there)) else { return nil }
    return .init(address: NetworkAddress(bytes(address, at, size)), bits: bits)
  }

  /// Which of them are Wi-Fi or Ethernet, by name.
  private static func links() -> [String: NetworkMark.Link] {
    let all = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] ?? []
    var links: [String: NetworkMark.Link] = [:]
    for one in all {
      guard let name = SCNetworkInterfaceGetBSDName(one) as String?, name.hasPrefix("en"),
        let kind = SCNetworkInterfaceGetInterfaceType(one)
      else { continue }
      if CFEqual(kind, kSCNetworkInterfaceTypeIEEE80211) { links[name] = .wifi }
      if CFEqual(kind, kSCNetworkInterfaceTypeEthernet) { links[name] = .ethernet }
    }
    return links
  }
}
