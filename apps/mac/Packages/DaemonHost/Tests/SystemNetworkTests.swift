import Foundation
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

/// A table as `netstat -rn` prints it, written as the system hands it over. The addresses are invented.
struct TestRouteTable {
  static let neighbour = "192.168.4.77"
  static let interfaces: [Int: NetworkInterface] = [
    1: .init(name: "lo0", link: nil, own: [own("127.0.0.1", 8), own("::1", 128)]),
    4: .init(
      name: "en0", link: .ethernet,
      own: [
        own("fe80::9", 64), own("192.168.4.9", 22), own("fd12:3456:789a:1::9", 64),
        own("2001:db8:0:1::9", 64),
      ]),
    5: .init(name: "en1", link: .wifi, own: [own("fe80::8", 64), own("10.9.0.8", 24)]),
    20: .init(name: "utun4", link: nil, own: [own("10.200.0.2", 32), own("fe80::7", 64)]),
  ]
  static let home = """
    default             192.168.4.1        UGSc  en0
    127.0.0.1           127.0.0.1          UH    lo0
    192.168.4.0/22      link#4             UCS   en0
    192.168.4.1/32      link#4             UCS   en0
    192.168.4.1         2:0:0:0:0:a1       UHL   en0
    192.168.4.9         2:0:0:0:0:9        UHL   lo0
    \(neighbour)        link#4             UHL   en0
    224.0.0.0/4         link#4             UmCS  en0
    default             fe80::1%en0        UGc   en0
    default             fe80::%utun4       UGcI  utun4
    ::1                 ::1                UHL   lo0
    fd12:3456:789a:1::/64  link#4          UC    en0
    fd42:1:2:3::/64     fe80::b0%en0       UGc   en0
    fe80::%en0/64       link#4             UCI   en0
    fe80::1%en0         2:0:0:0:0:a1       UHL   en0
    fe80::b0%en0        2:0:0:0:0:b0       UHL   en0
    ff02::%en0/32       link#4             UmCI  en0
    """

  static func own(_ text: String, _ bits: Int) -> NetworkInterface.Own {
    .init(address: NetworkAddress(bytes(text)), bits: bits)
  }
  static func bytes(_ text: String) -> [UInt8] {
    let isV4 = !text.contains(":")
    var out = [UInt8](repeating: 0, count: isV4 ? 4 : 16)
    precondition(inet_pton(isV4 ? AF_INET : AF_INET6, text, &out) == 1, text)
    return out
  }
  private static func number(_ name: Substring) -> Int {
    interfaces.first { $0.value.name == name }!.key
  }
  private static func raw(_ value: some Any) -> [UInt8] { withUnsafeBytes(of: value) { Array($0) } }

  /// The record of an address. The system puts the interface of a link-local one into the address.
  private static func record(_ text: Substring) -> [UInt8] {
    let parts = text.split(separator: "%")
    var address = bytes(String(parts[0]))
    if address.count == 4 {
      return [16, UInt8(AF_INET), 0, 0] + address + [UInt8](repeating: 0, count: 8)
    }
    if parts.count == 2 { address[3] = UInt8(number(parts[1])) }
    return [28, UInt8(AF_INET6)] + [UInt8](repeating: 0, count: 6) + address + [0, 0, 0, 0]
  }
  private static func gateway(_ text: Substring, _ on: Int) -> [UInt8] {
    let head: ([UInt8]) -> [UInt8] = {
      [20, UInt8(AF_LINK), UInt8(on), 0, 6, 0, UInt8($0.count), 0] + $0
    }
    let hardware = text.split(separator: ":").compactMap { UInt8($0, radix: 16) }
    if text.hasPrefix("link#") { return head([]) + [UInt8](repeating: 0, count: 12) }
    if hardware.count == 6, !text.contains("::") {
      return head(hardware) + [UInt8](repeating: 0, count: 6)
    }
    return record(text)
  }
  /// Without the zeros at its end, as the system keeps it.
  private static func mask(_ bits: Int, isV4: Bool) -> [UInt8] {
    let ones = NetworkAddress([UInt8](repeating: 0xff, count: isV4 ? 4 : 16)).network(bits)
    guard let last = ones.lastIndex(where: { $0 != 0 }) else { return [0] }
    let all = [0, 0] + [UInt8](repeating: 0, count: isV4 ? 2 : 6) + ones[...last]
    return [UInt8(all.count)] + all.dropFirst()
  }
  private static func filled(_ part: [UInt8]) -> [UInt8] {
    part + [UInt8](repeating: 0, count: (4 - part.count % 4) % 4)
  }

  static func row(_ line: Substring) -> (isV4: Bool, bytes: [UInt8]) {
    let words = line.split(separator: " ")
    let on = number(words[3])
    let isV4 = !(words[0] == "default" ? words[1] : words[0]).contains(":")
    let target = words[0].split(separator: "/")
    let isHost = words[0] != "default" && target.count == 1
    let to = words[0] == "default" ? (isV4 ? "0.0.0.0" : "::") : target[0]
    let bits = words[0] == "default" ? 0 : target.count == 2 ? Int(target[1])! : 0
    let letters: [Character: Int32] = [
      "U": RTF_UP, "G": RTF_GATEWAY, "H": RTF_HOST, "S": RTF_STATIC, "C": RTF_CLONING,
      "c": RTF_PRCLONING, "L": RTF_LLINFO, "I": RTF_IFSCOPE, "m": RTF_MULTICAST, "R": RTF_REJECT,
    ]
    let rest =
      filled(record(to)) + filled(gateway(words[1], on))
      + (isHost ? [] : filled(mask(bits, isV4: isV4)))
    var head = rt_msghdr2()
    head.rtm_msglen = UInt16(MemoryLayout<rt_msghdr2>.size + rest.count)
    head.rtm_version = UInt8(RTM_VERSION)
    head.rtm_type = UInt8(RTM_GET2)
    head.rtm_index = UInt16(on)
    head.rtm_flags = words[2].reduce(0) { $0 | letters[$1]! }
    head.rtm_addrs = RTA_DST | RTA_GATEWAY | (isHost ? 0 : RTA_NETMASK)
    return (isV4, raw(head) + rest)
  }

  static func parsed(_ text: String) -> [RouteEntry]? {
    let rows = text.split(separator: "\n").map(row)
    guard let v4 = RouteTable.parse(rows.filter(\.isV4).flatMap(\.bytes), AF_INET),
      let v6 = RouteTable.parse(rows.filter { !$0.isV4 }.flatMap(\.bytes), AF_INET6)
    else { return nil }
    return v4 + v6
  }
  static func facts(
    _ text: String, _ interfaces: [Int: NetworkInterface] = interfaces
  ) throws -> NetworkFacts? {
    let found = SystemNetwork.connection(try #require(parsed(text)), interfaces)
    return found.flatMap { found in
      NetworkWays.best(found).map { found.facts($0, since: Date(timeIntervalSince1970: 0)) }
    }
  }
  static func with(_ lines: String) -> String { home + "\n" + lines }
  static func without(_ word: String) -> String {
    home.split(separator: "\n").filter { !$0.contains(word) }.joined(separator: "\n")
  }
}

@Suite("house.routes") struct SystemNetworkTests {
  private typealias Table = TestRouteTable

  @Test func aHomeIsItsRouterItsNetworksAndWhatLiesBehindABorderRouter() throws {
    let facts = try #require(try Table.facts(Table.home))
    #expect(facts.proof == .hardware("02:00:00:00:00:a1") && facts.link == .ethernet)
    #expect(facts.subnet == "192.168.4.0/22")
    #expect(facts.prefixes == ["fd12:3456:789a:1::/64", "2001:db8:0:1::/64"])
    #expect(facts.waysOut == ["192.168.4.1", "fe80::1%en0", "fe80::%utun4"])
    // The network of the provider is no part of what the house may reach.
    #expect(
      facts.home
        == HomeFacts(
          interface: "en0", v4: "192.168.4.9", v6: "fe80::9%en0",
          prefixes: ["192.168.4.0/22", "fd12:3456:789a:1::/64"],
          routes: [.init(prefix: "fd42:1:2:3::/64", router: "fe80::b0%en0")],
          // Of every interface, and none of the loopback one.
          own: [
            "10.200.0.2", "10.9.0.8", "192.168.4.9", "2001:db8:0:1::9", "fd12:3456:789a:1::9",
            "fe80::7%utun4", "fe80::8%en1", "fe80::9%en0",
          ]))
  }

  @Test func aVPNChangesNeitherTheHomeNorItsMark() throws {
    let home = try #require(try Table.facts(Table.home))
    let key = Data(repeating: 7, count: 32)
    let halves = Table.with(
      """
      0.0.0.0/1           10.200.0.1         UGSc  utun4
      128.0.0.0/1         10.200.0.1         UGSc  utun4
      8000::/1            fe80::5%utun4      UGSc  utun4
      """)
    // Or it takes the default route, and the one of the home is left for its interface alone.
    let whole =
      Table.without("192.168.4.1        UGSc") + """

        default             link#20            UCS   utun4
        default             192.168.4.1        UGScI en0
        """
    for (text, more) in [(halves, ["10.200.0.1", "fe80::5%utun4"]), (whole, [])] {
      let facts = try #require(try Table.facts(text))
      #expect(facts.home == home.home && facts.proof == home.proof)
      #expect(NetworkWatch.mark(of: facts, key: key) == NetworkWatch.mark(of: home, key: key))
      let ways = Set(try #require(facts.waysOut))
      #expect(ways == Set(try #require(home.waysOut) + more))
    }
  }

  /// What is meant for the home would go to a network that nobody has called one.
  @Test func whereAVPNLeadsToTheAddressesOfTheHomeThereIsNone() throws {
    let home = try #require(try Table.facts(Table.home)?.home)
    for line in [
      "192.168.4.0/22   10.200.0.1  UGSc  utun4", "192.168.5.0/24   link#20     UCS   utun4",
      "192.168.4.77     link#20     UHS   utun4",
    ] {
      let facts = try #require(try Table.facts(Table.with(line)))
      #expect(facts.home == nil, "\(line)")
      #expect(facts.subnet == "192.168.4.0/22", "the network is still the same one")
    }
    var less = home
    less.prefixes = ["192.168.4.0/22"]
    #expect(
      try Table.facts(Table.with("fd12:3456:789a:1::/64  fe80::5%utun4  UGSc  utun4"))?.home == less
    )
    less = home
    less.routes = []
    #expect(try Table.facts(Table.with("fd42:1:2:3::/64  link#20  UCS  utun4"))?.home == less)
    for (line, why) in [
      ("192.168.0.0/16   10.200.0.1  UGSc  utun4", "the narrower one of the home counts"),
      ("192.168.8.0/22   10.200.0.1  UGSc  utun4", "beside the home"),
      ("192.168.4.0/22   link#5      UCSI  en1", "for that interface alone"),
      ("192.168.4.9      link#5      UHS   en1", "an address of this Mac"),
    ] {
      #expect(try Table.facts(Table.with(line))?.home == home, "\(why)")
    }
  }

  @Test func onlyAPrivateNetworkBehindANeighbourOnThisInterfaceIsBehindTheHome() throws {
    for (line, why) in [
      ("fd42:9::/48     fe80::b0%en0     UGc   en0", "wider"),
      ("2001:db8:9::/64 fe80::b0%en0     UGc   en0", "global"),
      ("fd42:9::/64     fe80::5%utun4    UGc   utun4", "in a tunnel"),
      ("fd42:9::/64     fe80::5%en1      UGc   en1", "on another interface"),
      ("fd42:9::/64     fd12:3456:789a:1::b0  UGc  en0", "from no neighbour"),
      ("fd42:9::/64     fe80::b0%en0     UGcR  en0", "refused by the system"),
      ("fd42:9::5       fe80::b0%en0     UGH   en0", "one address"),
      ("10.7.0.0/16     192.168.4.2      UGSc  en0", "of the older kind"),
    ] {
      let facts = try Table.facts(Table.with(line))
      #expect(facts?.home == (try Table.facts(Table.home))?.home, "\(why)")
    }
    // As many as fit into one word. The daemon takes none of a longer list. The order of the system chooses none of them,
    // and how many were left out is known.
    let many = (1...40).map { "fd42:9:0:\($0)::/64  fe80::b0%en0  UGc  en0" }
    let found = try [many, many.reversed()].map {
      try #require(try Table.facts(Table.with($0.joined(separator: "\n")))?.home)
    }
    #expect(found[0] == found[1])
    #expect(found[0].routes.count == HomeFacts.most && found[0].leftOut == 41 - HomeFacts.most)
    let last = many.first(where: { $0.hasPrefix("fd42:9:0:17:") }) ?? ""
    let one = try Table.facts(Table.with((many.prefix(16) + [last]).joined(separator: "\n")))
    #expect(one?.home?.leftOut == 2, "one of the home, sixteen, and one more")
  }

  @Test func theConnectionInUseIsTheOneThatCounts() throws {
    let both = Table.with(
      """
      default             10.9.0.1           UGScI en1
      10.9.0.1            2:0:0:0:0:c1       UHL   en1
      """)
    #expect(try Table.facts(both)?.home?.interface == "en0")
    // Wi-Fi alone, when the cable is pulled.
    let wifi = """
      default             10.9.0.1           UGSc  en1
      10.9.0.1            2:0:0:0:0:c1       UHL   en1
      """
    let facts = try #require(try Table.facts(wifi))
    #expect(facts.link == .wifi && facts.subnet == "10.9.0.0/24" && facts.home?.v4 == "10.9.0.8")
    // By IPv6 alone.
    let newer = try #require(try Table.facts(Table.without("192.168.4.1 ")))
    #expect(newer.proof == .hardware("02:00:00:00:00:a1") && newer.home?.interface == "en0")
    // At an address of the internet it is no home, and still a network.
    var open = Table.interfaces
    open[4]?.own = [Table.own("198.51.100.9", 24)]
    let facing = try #require(
      try Table.facts(
        """
        default             198.51.100.1       UGSc  en0
        198.51.100.1        2:0:0:0:0:d1       UHL   en0
        """, open))
    #expect(facing.home == nil && facing.waysOut == ["198.51.100.1"])
  }

  @Test func withoutARouterThatIsKnownThereIsNoNetwork() throws {
    // With nothing else that would tell this network from another (`NetworkProofTests`).
    var plain = Table.interfaces
    plain[4]?.own = [Table.own("192.168.4.9", 22)]
    for text in [
      "127.0.0.1  127.0.0.1  UH  lo0",
      "default  10.200.0.1  UGSc  utun4",
      // It has not answered yet, or the system does not say who it is.
      "default  192.168.4.1  UGSc  en0",
      "default  192.168.4.1  UGSc  en0\n192.168.4.1  link#4  UHL  en0",
      "default  192.168.4.1  UGSc  en0\n192.168.4.1  2:0:0:0:0:0  UHL  en0",
      // The answer came on another interface.
      "default  192.168.4.1  UGSc  en0\n192.168.4.1  2:0:0:0:0:a1  UHL  en1",
    ] { #expect(try Table.facts(text, plain) == nil, "\(text)") }
    // A way out over an interface that has no name here makes all of them unknown.
    var fewer = Table.interfaces
    fewer[20] = nil
    let facts = try #require(try Table.facts(Table.home, fewer))
    #expect(facts.waysOut == nil && facts.home != nil)
  }

  @Test func aTableThatCannotBeReadWholeIsNotReadAtAll() throws {
    let good = Table.row("default  192.168.4.1  UGSc  en0").bytes
    let other = Table.row("192.168.4.0/22  link#4  UCS  en0").bytes
    #expect(RouteTable.parse(good + other, AF_INET)?.map(\.bits) == [0, 22])
    #expect(RouteTable.parse([], AF_INET) == [])
    // Cut anywhere, it ends without a crash and without an answer.
    for end in 1..<good.count { #expect(RouteTable.parse(Array(good.prefix(end)), AF_INET) == nil) }
    func changed(_ at: Int, _ to: UInt8) -> [UInt8] {
      var bytes = good
      bytes[at] = to
      return other + bytes
    }
    let first = MemoryLayout<rt_msghdr2>.size
    for (bytes, why) in [
      (changed(0, 0), "a row without a length"), (changed(0, 91), "shorter than its head"),
      (changed(0, 255), "longer than the table"), (changed(2, 4), "another version"),
      (changed(3, 1), "another kind"), (changed(first, 200), "an address that is too long"),
      (changed(first, 6), "half an address"), (changed(first + 1, 30), "another family"),
    ] { #expect(RouteTable.parse(bytes, AF_INET) == nil, "\(why)") }
    #expect(RouteTable.ones([255, 255, 252, 0]) == 22 && RouteTable.ones([]) == 0)
    for gap in [[255, 0, 255, 0], [255, 253], [0, 255]] as [[UInt8]] {
      #expect(RouteTable.ones(gap) == nil)
    }
  }

  /// The table of the Mac that runs this, beside what the system's own program says. Nothing is sent, and it stays here.
  @Test func theTableOfThisMacIsReadWhole() throws {
    let routes = try #require(RouteTable.read())
    let interfaces = try #require(SystemNetwork.interfaces())
    #expect(interfaces.values.contains { $0.name == "lo0" && $0.link == nil && !$0.own.isEmpty })
    let process = Process()
    let out = Pipe()
    process.executableURL = URL(filePath: "/sbin/route")
    process.arguments = ["-n", "get", "default"]
    (process.standardOutput, process.standardError) = (out, FileHandle.nullDevice)
    try process.run()
    let said = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    process.waitUntilExit()
    func value(_ name: String) -> String? {
      said.split(separator: "\n").first { $0.contains("\(name): ") }?
        .split(separator: " ").last.map(String.init)
    }
    guard let router = value("gateway"), let on = value("interface"), on.hasPrefix("en") else {
      return
    }
    let has = routes.contains { route in
      guard case .address(let one) = route.gateway, route.bits == 0 else { return false }
      return one.text == router && interfaces[route.interface]?.name == on
    }
    #expect(has)
    // GitHub's Macs have not always said who their router is. What is there then is printed, without the address.
    let neighbours = routes.filter {
      interfaces[$0.interface]?.name == on && $0.destination.text == router
        && $0.flags & RTF_HOST != 0
    }.map { row in
      switch row.gateway {
      case .hardware(let bytes):
        bytes.dropFirst().contains { $0 != 0 } ? "an address" : "zeros"
      case .link: "no answer yet"
      case .address: "something else"
      }
    }
    print("E25 the router as a neighbour in the table: \(neighbours)")
    let network = SystemNetwork()
    let facts = network.facts()
    let kind =
      switch facts?.proof {
      case .hardware: "its hardware address"
      case .none: "nothing yet"
      default: "something weaker"
      }
    print("E25 at the first look the network is known by: \(kind)")
    // A weaker way waits for the router to answer.
    #expect(kind != "something weaker")
    guard neighbours.contains("an address") || facts != nil else { return }
    let now = try #require(facts)
    #expect(now.waysOut?.contains(router) == true && now.home?.interface == on)
    #expect(network.facts() == now, "the same connection since the same time")
  }
}
