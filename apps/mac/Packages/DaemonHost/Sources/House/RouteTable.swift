import Darwin

/// An address as the system holds it: 4 bytes or 16. A link-local one has the number of its interface beside it.
struct NetworkAddress: Hashable, Sendable {
  var bytes: [UInt8]
  var scope: Int?

  init(_ bytes: [UInt8], scope: Int? = nil) {
    self.bytes = bytes
    self.scope = nil
    guard isLinkLocal else { return }
    // The system writes the interface into the address itself, where the standard has zeros.
    let inside = Int(bytes[2]) << 8 | Int(bytes[3])
    self.scope = inside != 0 ? inside : scope
    self.bytes.replaceSubrange(2..<4, with: [0, 0])
  }

  var isV4: Bool { bytes.count == 4 }
  /// fe80::/10
  var isLoopback: Bool {
    isV4 ? bytes[0] == 127 : bytes.dropLast().allSatisfy { $0 == 0 } && bytes.last == 1
  }
  var isLinkLocal: Bool { bytes.count == 16 && bytes[0] == 0xfe && bytes[1] & 0xc0 == 0x80 }

  /// The address of its network of this size.
  func network(_ bits: Int) -> [UInt8] {
    bytes.enumerated().map { place, byte in
      let left = min(max(bits - place * 8, 0), 8)
      return byte & UInt8(truncatingIfNeeded: 0xff00 >> left)
    }
  }
  /// Without its interface.
  var text: String { Self.text(bytes) }
  static func text(_ bytes: [UInt8]) -> String {
    var out = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
    let family = bytes.count == 4 ? AF_INET : AF_INET6
    guard inet_ntop(family, bytes, &out, socklen_t(out.count)) != nil else { return "" }
    return String(decoding: out.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
  }
}

/// One row of the system's table of routes.
struct RouteEntry: Equatable, Sendable {
  enum Gateway: Equatable, Sendable {
    case address(NetworkAddress)
    /// The hardware address of a neighbour.
    case hardware([UInt8])
    /// The network lies at the interface itself, or the neighbour did not answer yet.
    case link
  }
  var destination: NetworkAddress
  var bits: Int
  var gateway: Gateway
  /// The number of the interface.
  var interface: Int
  var flags: Int32

  /// It leads somewhere through a router.
  var isWay: Bool {
    flags & (RTF_UP | RTF_GATEWAY) == RTF_UP | RTF_GATEWAY
      && flags & (RTF_REJECT | RTF_BLACKHOLE) == 0
  }
  /// For one interface alone: the system takes it for nobody who does not ask for that interface.
  var isScoped: Bool { flags & RTF_IFSCOPE != 0 }
}

/// The table as the system hands it over (`NET_RT_DUMP2`): one message for each row, with its addresses behind it.
enum RouteTable {
  /// Nil when the system does not hand it over, or when one row of it cannot be read.
  static func read() -> [RouteEntry]? {
    guard let v4 = dump(AF_INET), let v6 = dump(AF_INET6) else { return nil }
    guard let older = parse(v4, AF_INET), let newer = parse(v6, AF_INET6) else { return nil }
    return older + newer
  }

  private static func dump(_ family: Int32) -> [UInt8]? {
    var name = [CTL_NET, PF_ROUTE, 0, family, NET_RT_DUMP2, 0]
    // It may grow between the two questions.
    for _ in 0..<4 {
      var size = 0
      guard sysctl(&name, 6, nil, &size, nil, 0) == 0 else { return nil }
      size += size / 4 + 1024
      var bytes = [UInt8](repeating: 0, count: size)
      if sysctl(&name, 6, &bytes, &size, nil, 0) == 0 { return Array(bytes.prefix(size)) }
      guard errno == ENOMEM else { return nil }
    }
    return nil
  }

  /// A row that cannot be read makes all of it unknown: it could be the way out of this network.
  static func parse(_ bytes: [UInt8], _ family: Int32) -> [RouteEntry]? {
    var rows: [RouteEntry] = []
    var at = 0
    while at < bytes.count {
      guard let length = number(bytes, at, UInt16.self).map(Int.init),
        length >= MemoryLayout<rt_msghdr2>.size, at + length <= bytes.count,
        let row = row(Array(bytes[at..<at + length]), family)
      else { return nil }
      rows.append(row)
      at += length
    }
    return rows
  }

  private static func number<T: FixedWidthInteger>(_ bytes: [UInt8], _ at: Int, _: T.Type) -> T? {
    guard at >= 0, at + MemoryLayout<T>.size <= bytes.count else { return nil }
    return bytes.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: at, as: T.self) }
  }

  private static func row(_ message: [UInt8], _ family: Int32) -> RouteEntry? {
    typealias Header = rt_msghdr2
    guard message[2] == UInt8(RTM_VERSION), message[3] == UInt8(RTM_GET2),
      let interface = number(message, MemoryLayout<Header>.offset(of: \.rtm_index)!, UInt16.self),
      let flags = number(message, MemoryLayout<Header>.offset(of: \.rtm_flags)!, Int32.self),
      let which = number(message, MemoryLayout<Header>.offset(of: \.rtm_addrs)!, Int32.self),
      let parts = parts(message.dropFirst(MemoryLayout<Header>.size), which),
      let destination = parts[RTA_DST].flatMap({ address($0, family) }),
      let gateway = parts[RTA_GATEWAY].flatMap({ gateway($0, family) }),
      let bits = bits(parts[RTA_NETMASK], destination, flags)
    else { return nil }
    return RouteEntry(
      destination: destination, bits: bits, gateway: gateway, interface: Int(interface),
      flags: flags)
  }

  /// The addresses behind the header, each by its bit. Each fills up to a multiple of 4, and an empty one takes 4.
  private static func parts(_ rest: ArraySlice<UInt8>, _ which: Int32) -> [Int32: [UInt8]]? {
    var all: [Int32: [UInt8]] = [:]
    var rest = rest
    for place in 0..<Int32(RTAX_MAX) where which & (1 << place) != 0 {
      guard let length = rest.first.map(Int.init), length <= rest.count else { return nil }
      all[1 << place] = Array(rest.prefix(length))
      rest = rest.dropFirst(length == 0 ? 4 : (length + 3) & ~3)
    }
    return all
  }

  /// Where the address begins in its record, and its size.
  private static func shape(_ family: Int32) -> (at: Int, size: Int) {
    family == AF_INET ? (4, 4) : (8, 16)
  }
  private static func address(_ part: [UInt8], _ family: Int32) -> NetworkAddress? {
    let (at, size) = shape(family)
    guard part.count >= at + size, part[1] == UInt8(family) else { return nil }
    let scope = family == AF_INET6 ? number(part, 24, UInt32.self).map(Int.init) : nil
    return NetworkAddress(Array(part[at..<at + size]), scope: scope == 0 ? nil : scope)
  }
  private static func gateway(_ part: [UInt8], _ family: Int32) -> RouteEntry.Gateway? {
    guard part.count > 1 else { return nil }
    guard part[1] == UInt8(AF_LINK) else { return address(part, family).map { .address($0) } }
    // The name of the interface comes first, and then the address.
    guard part.count >= 8 else { return nil }
    let (from, size) = (8 + Int(part[5]), Int(part[6]))
    guard size == 6 else { return .link }
    return part.count >= from + size ? .hardware(Array(part[from..<from + size])) : nil
  }
  /// The mask comes without the zeros at its end, down to nothing for a default route.
  private static func bits(_ mask: [UInt8]?, _ to: NetworkAddress, _ flags: Int32) -> Int? {
    if flags & RTF_HOST != 0 { return to.bytes.count * 8 }
    guard let mask else { return to.bytes.allSatisfy { $0 == 0 } ? 0 : nil }
    let at = to.isV4 ? 4 : 8
    return ones(Array(mask.dropFirst(at).prefix(to.bytes.count)))
  }
  /// Nil for a mask with a gap in it.
  static func ones(_ mask: [UInt8]) -> Int? {
    var bits = 0
    for (place, byte) in mask.enumerated() {
      let here = (~byte).leadingZeroBitCount
      guard byte == UInt8(truncatingIfNeeded: 0xff00 >> here), here == 0 || bits == place * 8 else {
        return nil
      }
      bits += here
    }
    return bits
  }
}
