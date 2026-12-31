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
    /// Whether this route leads to all of this network, or to a part of it.
    func isTaken(by route: RouteEntry) -> Bool {
      route.destination.isV4 == address.isV4 && route.bits >= bits
        && route.destination.network(bits) == address.network(bits)
    }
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
  private let notes = SystemNotes()
  private let book = Mutex(ConnectionBook())

  public init() {
    changing = socket(PF_ROUTE, SOCK_RAW, 0)
    guard changing >= 0 else { return }
    _ = fcntl(changing, F_SETFD, FD_CLOEXEC)
    _ = fcntl(changing, F_SETFL, O_NONBLOCK)
  }
  deinit { if changing >= 0 { close(changing) } }

  public func facts() -> NetworkFacts? { look().facts }

  /// `again`: in how many seconds to look again, though nothing changes.
  private func look() -> (facts: NetworkFacts?, again: Double?) {
    book.withLock { book in
      var found = changing < 0 ? nil : Self.read()
      if let place = found?.place {
        found?.noted = notes.hardware(of: place.router, on: place.interface)
      }
      // Asked last: a connection that broke while the table was read is not the one that was read.
      let hasBroken = notes.hasBroken()
      let facts = book.look(
        found, isWatched: hasBroken != nil, hasBroken: hasBroken ?? false, at: .now,
        seconds: ProcessInfo.processInfo.systemUptime)
      return (facts, book.again)
    }
  }

  /// The system also says each time that a neighbour comes or goes. Only what makes the facts others counts.
  public func changes() -> AsyncStream<Void> {
    let changing = changing
    guard changing >= 0 else { return AsyncStream { $0.finish() } }
    return AsyncStream(bufferingPolicy: .bufferingNewest(1)) { stream in
      let queue = DispatchQueue(label: "xinu.network")
      let source = DispatchSource.makeReadSource(fileDescriptor: changing, queue: queue)
      let last = Mutex(facts())
      @Sendable func check() {
        let (now, again) = look()
        let isNew = last.withLock { last in
          defer { last = now }
          return last != now
        }
        if isNew { stream.yield() }
        guard let again else { return }
        queue.asyncAfter(deadline: .now() + again) { if !source.isCancelled { check() } }
      }
      source.setEventHandler { [changing] in
        var room = [UInt8](repeating: 0, count: 4096)
        // What was lost for want of room has changed something as well.
        while Darwin.read(changing, &room, room.count) > 0 || errno == ENOBUFS || errno == EINTR {}
        check()
      }
      stream.onTermination = { _ in source.cancel() }
      source.activate()
      // It may wait for something already that no change will tell.
      queue.async { check() }
    }
  }

  private static func read() -> Connection? {
    guard let routes = RouteTable.read(), let interfaces = interfaces() else { return nil }
    return connection(routes, interfaces)
  }

  /// Which connection this Mac has, whatever a VPN lays over it: the default route of Wi-Fi or Ethernet.
  static func connection(
    _ routes: [RouteEntry], _ interfaces: [Int: NetworkInterface]
  ) -> Connection? {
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
      let on = interfaces[way.interface], let link = on.link
    else { return nil }
    // Of several addresses the one that the router is a neighbour of.
    let older = on.own.filter(\.address.isV4)
    let mine =
      older.first { router.isV4 && $0.address.network($0.bits) == router.network($0.bits) }
      ?? older.first
    let prefixes = on.own.filter { !$0.address.isV4 && !$0.address.isLinkLocal && $0.bits < 128 }
    let routers = ways.filter { $0.0.interface == way.interface && $0.1.isLinkLocal }.map(\.1)
    return Connection(
      place: .init(
        interface: on.name, link: link, router: router, subnet: mine?.network,
        own: mine?.address.text),
      neighbour: hardware(of: router, on: way.interface, routes), routers: unique(routers),
      networks: prefixes, prefixes: unique(prefixes.map(\.network)),
      waysOut: waysOut(routes, interfaces),
      home: home(routes, on, way.interface, mine, interfaces))
  }

  /// As the neighbour told it.
  private static func hardware(
    of router: NetworkAddress, on interface: Int, _ routes: [RouteEntry]
  ) -> [UInt8]? {
    for route in routes where route.interface == interface && route.destination == router {
      if route.bits == router.bytes.count * 8, case .hardware(let bytes) = route.gateway {
        return bytes
      }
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
    _ routes: [RouteEntry], _ on: NetworkInterface, _ interface: Int,
    _ mine: NetworkInterface.Own?, _ interfaces: [Int: NetworkInterface]
  ) -> HomeFacts? {
    let own = Self.own(interfaces)
    guard own.count <= HomeFacts.mostOwn else { return nil }
    // A VPN may lead to the same addresses as the home, and then the system sends there what is meant for the home. A route
    // that is for one interface alone takes nobody away, and neither does the way to an address of this Mac.
    let mac = interfaces.values.flatMap(\.own).map(\.address)
    let elsewhere = routes.filter { route in
      guard route.interface != interface, !route.isScoped, route.flags & RTF_UP != 0 else {
        return false
      }
      let isLoopback = interfaces[route.interface]?.own.contains { $0.address.isLoopback } == true
      let isOne = route.bits == route.destination.bytes.count * 8
      return !isLoopback && !(isOne && mac.contains(route.destination))
    }
    func isOurs(_ network: NetworkInterface.Own) -> Bool {
      !elsewhere.contains { network.isTaken(by: $0) }
    }
    if let mine, mine.isPrivate, !isOurs(mine) { return nil }
    let v4 = mine.flatMap { $0.isPrivate ? $0.address.text : nil }
    let v6 = on.own.first { $0.address.isLinkLocal }.map { "\($0.address.text)%\(on.name)" }
    guard v4 != nil || v6 != nil else { return nil }
    // A border router of Thread says that a network lies behind it (R-614).
    let behind = routes.compactMap { route -> HomeFacts.Route? in
      let network = NetworkInterface.Own(address: route.destination, bits: route.bits)
      guard route.isWay, route.interface == interface, !route.destination.isV4, network.isPrivate,
        isOurs(network),
        case .address(let router) = route.gateway, router.isLinkLocal,
        router.scope ?? interface == interface
      else { return nil }
      return .init(prefix: network.network, router: "\(router.text)%\(on.name)")
    }
    // The system gives them in any order it likes. In one of their own the same ones stay when there are too many.
    let prefixes = Set(on.own.filter { $0.isPrivate && isOurs($0) }.map(\.network)).sorted()
    let all = Set(behind).sorted { ($0.prefix, $0.router) < ($1.prefix, $1.router) }
    let most = HomeFacts.most
    return HomeFacts(
      interface: on.name, v4: v4, v6: v6, prefixes: Array(prefixes.prefix(most)),
      routes: Array(all.prefix(most)), own: own,
      leftOut: max(prefixes.count - most, 0) + max(all.count - most, 0))
  }

  /// Every address of this Mac that a datagram could name. A link-local one counts on its interface alone.
  private static func own(_ interfaces: [Int: NetworkInterface]) -> [String] {
    let all = interfaces.values.flatMap { on in
      on.own.map(\.address).filter { !$0.isLoopback }.map {
        $0.isLinkLocal ? "\($0.text)%\(on.name)" : $0.text
      }
    }
    return Set(all).sorted()
  }

  private static func unique<T: Hashable>(_ all: [T]) -> [T] {
    var seen: Set<T> = []
    return all.filter { seen.insert($0).inserted }
  }

  /// By their numbers. Nil when the system does not name them.
  static func interfaces(requireAll: Bool = false) -> [Int: NetworkInterface]? {
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0 else { return nil }
    defer { freeifaddrs(head) }
    let links = links()
    var all: [Int: NetworkInterface] = [:]
    var next = head
    while let one = next?.pointee {
      next = one.ifa_next
      let index = Int(if_nametoindex(one.ifa_name))
      guard index != 0 else {
        if requireAll { return nil }
        continue
      }
      let name = String(cString: one.ifa_name)
      var face = all[index] ?? NetworkInterface(name: name, link: links[name])
      if let own = own(one) {
        face.own.append(own)
      } else if requireAll, let address = one.ifa_addr,
        [AF_INET, AF_INET6].contains(Int32(address.pointee.sa_family))
      {
        return nil
      }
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
