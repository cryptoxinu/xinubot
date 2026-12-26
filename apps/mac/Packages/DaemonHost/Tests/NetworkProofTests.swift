import Foundation
import Testing
import XinuProtocol

@testable import DaemonHost

private func address(_ text: String, _ scope: Int? = nil) -> NetworkAddress {
  var out = [UInt8](repeating: 0, count: text.contains(":") ? 16 : 4)
  precondition(inet_pton(text.contains(":") ? AF_INET6 : AF_INET, text, &out) == 1, text)
  return NetworkAddress(out, scope: scope)
}
private func network(_ text: String, _ bits: Int = 64) -> NetworkInterface.Own {
  .init(address: address(text), bits: bits)
}

/// A home in which each way finds something. All of it is made up.
private let home = Connection(
  place: .init(
    interface: "en0", link: .ethernet, router: address("192.0.2.1"), subnet: "192.0.2.0/24",
    own: "192.0.2.9"),
  neighbour: [2, 0, 0, 0, 0, 0xa1], noted: [2, 0, 0, 0, 0, 0xa1],
  routers: [address("fe80::51a7:9c3e:204d:8b16", 4)],
  networks: [network("fd12:3456:789a:1::9"), network("2001:db8:0:1::9")],
  prefixes: ["fd12:3456:789a:1::/64", "2001:db8:0:1::/64"])
private func changed(_ change: (inout Connection) -> Void) -> Connection {
  var one = home
  change(&one)
  return one
}
private let hardware = NetworkProof.hardware("02:00:00:00:00:a1")
private let router = NetworkProof.address("fe80::51a7:9c3e:204d:8b16")
private let own = NetworkProof.ownNetworks(["fd12:3456:789a:1::/64"], router: "192.0.2.1")
/// Without the hardware address, and then without each next one.
private let silent = changed { ($0.neighbour, $0.noted) = (nil, nil) }
private let older = changed {
  ($0.neighbour, $0.noted, $0.routers) = (nil, nil, [address("fe80::1", 4)])
}
private let bare = changed {
  ($0.neighbour, $0.noted, $0.routers, $0.networks) = (nil, nil, [], [])
}

@Suite("house.proof") struct NetworkProofTests {
  private let key = Data(repeating: 7, count: 32)

  @Test func theBestThatIsThereCounts() {
    #expect(NetworkWays.best(home) == hardware)
    #expect(NetworkWays.best(changed { $0.neighbour = nil }) == hardware, "noted by the system")
    #expect(NetworkWays.best(changed { $0.neighbour = [2, 0, 0, 0, 0, 0] }) == hardware)
    #expect(NetworkWays.best(silent) == router)
    #expect(NetworkWays.best(older) == own)
    #expect(NetworkWays.best(bare) == nil)
    var watched = bare
    watched.id = "one"
    #expect(NetworkWays.best(watched) == .connection("one"))
    // Two routers of IPv6: neither is the one of the home.
    let two = changed {
      ($0.neighbour, $0.noted) = (nil, nil)
      $0.routers.append(address("fe80::7d02:4e9b:c1f5:3a68", 4))
    }
    #expect(NetworkWays.best(two) == own)
  }

  @Test func whatManyHomesShareTellsNone() {
    for (bytes, why) in [
      ([0, 0, 0, 0, 0, 0], "zeros"), ([2, 0, 0, 0, 0, 0], "macOS does not say it"),
      ([0, 0, 0x5e, 0, 1, 7], "VRRP"), ([0, 0, 0x5e, 0, 2, 7], "VRRP of IPv6"),
      ([0, 0, 0x0c, 7, 0xac, 1], "HSRP"), ([0, 0, 0x0c, 0x9f, 0xf0, 1], "HSRP 2"),
      ([0, 0, 0x0c, 0x9f, 0xff, 0xff], "HSRP 2, the last"),
      ([0, 5, 0x73, 0xa0, 0, 1], "HSRP of IPv6"), ([0, 5, 0x73, 0xa0, 0x0f, 0xff], "its last"),
      ([0, 7, 0xb4, 0, 1, 1], "GLBP"), ([1, 0, 0x5e, 0, 0, 1], "a group"),
      ([255, 255, 255, 255, 255, 255], "everybody"), ([2, 0, 0, 1], "too short"),
    ] as [([UInt8], String)] { #expect(!NetworkWays.isOneOfAKind(hardware: bytes), "\(why)") }
    // The last three are devices of the makers whose range the shared ones lie in.
    for bytes in [
      [2, 0, 0, 0, 0, 0xa1], [0, 0, 0x0c, 0x9f, 0xef, 1], [0, 5, 0x73, 0xa0, 0x10, 1],
      [0, 7, 0xb4, 1, 1, 1],
    ] as [[UInt8]] { #expect(NetworkWays.isOneOfAKind(hardware: bytes)) }

    for text in [
      "fe80::1", "fe80::1:1", "fe80::1234", "fe80::1:0:0:1", "fe80::aaaa:aaaa:aaaa:aaaa",
      // Made of zeros and of the shared address of VRRP.
      "fe80::200:ff:fe00:0", "fe80::200:5eff:fe00:107",
      "fd12:3456:789a:1:51a7:9c3e:204d:8b16", "192.0.2.1",
    ] { #expect(!NetworkWays.isOneOfAKind(address(text)), "\(text)") }
    for text in ["fe80::51a7:9c3e:204d:8b16", "fe80::ff:fe00:a1"] {
      #expect(NetworkWays.isOneOfAKind(address(text)), "\(text)")
    }

    for one in [
      network("fd00::9"), network("fd00:1::9"), network("fdaa:aaaa:aaaa::9"),
      network("fd12::9"), network("fc12:3456:789a::9"), network("2001:db8:1234:1::9"),
      network("fd12:3456:789a::9", 48), network("192.0.2.9", 22),
    ] { #expect(!NetworkWays.isOneOfAKind(network: one), "\(one.network)") }
    #expect(NetworkWays.isOneOfAKind(network: network("fd12:3456:789a:1::9")))
  }

  @Test func noKindOfProofPassesForAnother() {
    let text = "fe80::51a7:9c3e:204d:8b16"
    let proofs: [NetworkProof] = [
      .hardware(text), .address(text), .ownNetworks([], router: text), .connection(text),
    ]
    let marks = proofs.map { proof in
      NetworkWatch.mark(of: home.facts(proof, since: .now), key: key)
    }
    #expect(Set(marks).count == 4)
    func mark(_ one: Connection) -> String? {
      NetworkWays.best(one).map {
        NetworkWatch.mark(of: one.facts($0, since: .now), key: key)
      }
    }
    // The prefix of the provider changes none of them; another subnet or router changes each that has it.
    for one in [home, silent, older] {
      var same = one
      same.networks.removeAll { $0.network.hasPrefix("2001") }
      same.prefixes.removeAll { $0.hasPrefix("2001") }
      #expect(mark(same) == mark(one))
      var other = one
      other.place.subnet = "198.51.100.0/24"
      #expect(mark(other) != mark(one))
    }
    var other = older
    other.place.router = address("192.0.2.2")
    #expect(mark(other) != mark(older))
  }

  @Test func theNotesOfTheSystemNameTheRouterOfThisInterface() {
    let at = address("192.0.2.1")
    func found(_ notes: [String: Any]...) -> [UInt8]? {
      SystemNotes.hardware(of: at, on: "en0", in: notes)
    }
    let note: [String: Any] = [
      "InterfaceName": "en0", "ARPResolvedIPAddress": "192.0.2.1",
      "ARPResolvedHardwareAddress": "2:0:0:0:0:a1",
    ]
    let signed: [String: Any] = [
      "InterfaceName": "en0",
      "NetworkSignature":
        "IPv4.Router=192.0.2.1;IPv4.RouterHardwareAddress=02:00:00:00:00:a1",
    ]
    #expect(found(note) == home.neighbour && found(signed) == home.neighbour)
    #expect(found(note, signed) == home.neighbour)
    #expect(found() == nil && found([:]) == nil)
    for (key, value) in [
      ("InterfaceName", "en1"), ("ARPResolvedIPAddress", "192.0.2.2"),
      ("ARPResolvedHardwareAddress", "2:0:0:0:a1"), ("ARPResolvedHardwareAddress", "2:0:0:0:0:g"),
    ] { #expect(found(note.merging([key: value]) { $1 }) == nil, "\(key) \(value)") }
    let other = note.merging(["ARPResolvedHardwareAddress": "2:0:0:0:0:b1"]) { $1 }
    #expect(found(note, other) == nil, "two that do not agree")
  }

  /// A book with a clock of its own, in which every connection has a number.
  private final class Trial {
    var book: ConnectionBook
    var seconds: Double = 100
    init() {
      let made = Counter()
      book = ConnectionBook(makeID: { "\(made.next())" })
    }
    func look(
      _ found: Connection?, after: Double = 1, isWatched: Bool = true, hasBroken: Bool = false
    ) -> NetworkFacts? {
      seconds += after
      return book.look(
        found, isWatched: isWatched, hasBroken: hasBroken,
        at: Date(timeIntervalSince1970: seconds), seconds: seconds)
    }
  }

  @Test func aWeakerWayWaitsForTheRouterToAnswer() {
    var trial = Trial()
    #expect(trial.look(silent) == nil && trial.book.again == ConnectionBook.patience)
    #expect(trial.look(silent, after: 4) == nil && trial.book.again == ConnectionBook.patience - 4)
    #expect(trial.look(home)?.proof == hardware && trial.book.again == nil)
    // When it never answers, somebody has to look again, and then the next way counts.
    trial = Trial()
    #expect(trial.look(silent) == nil)
    let facts = trial.look(silent, after: trial.book.again ?? 0)
    #expect(facts?.proof == router && trial.book.again == nil)
    #expect(facts?.since == Date(timeIntervalSince1970: 101), "since it came up")
  }

  @Test func whatWasKnownHoldsUntilTheConnectionBreaks() {
    var trial = Trial()
    let first = trial.look(home)
    // The system forgets a neighbour that says nothing for a while.
    #expect(trial.look(silent) == first && trial.look(bare, after: 3600) == first)
    #expect(trial.look(bare, hasBroken: true) == nil)
    // Another router that answers for the same address is another network at once.
    trial = Trial()
    #expect(trial.look(home)?.proof == hardware)
    let other = trial.look(changed { $0.neighbour = [2, 0, 0, 0, 0, 0xb1] })
    #expect(other?.proof == .hardware("02:00:00:00:00:b1"))
    #expect(other?.since == Date(timeIntervalSince1970: 102))
    // Nobody watched whether it broke: only what is there now counts.
    #expect(trial.look(bare, isWatched: false) == nil)
  }

  @Test func withoutAnyProofTheYesHoldsForThisConnectionAlone() throws {
    func known(_ trial: Trial) throws -> NetworkProof {
      _ = trial.look(bare)
      return try #require(trial.look(bare, after: ConnectionBook.patience)?.proof)
    }
    let trial = Trial()
    let first = try known(trial)
    #expect(first.rank == 3)
    #expect(trial.look(bare, after: 86_400)?.proof == first)
    // Broken, even when all is as before a moment later.
    #expect(trial.look(bare, hasBroken: true) == nil)
    var last = try known(trial)
    #expect(last != first)
    for (why, change) in [
      ("another address of this Mac", { $0.place.own = "192.0.2.10" }),
      ("another subnet", { $0.place.subnet = "192.0.2.0/25" }),
      ("another router", { $0.place.router = address("192.0.2.2") }),
      ("another interface", { $0.place.interface = "en1" }),
    ] as [(String, (inout Connection) -> Void)] {
      var moved = bare
      change(&moved)
      #expect(trial.look(moved) == nil, "\(why)")
      let next = try known(trial)
      #expect(next != last, "\(why)")
      last = next
    }
    #expect(trial.look(nil) == nil)
    let next = try known(trial)
    #expect(next != last, "no connection for a moment")
    // While the system does not say whether it broke, nobody knows it, and not the same one afterwards.
    #expect(trial.look(bare, after: 60, isWatched: false) == nil)
    #expect(try known(trial) != next)
    // The router answers after all: from then on it is known for good.
    #expect(trial.look(home)?.proof == hardware)
  }

  /// With a word in the system's store that nobody else reads. Only on GitHub's Macs: writing there needs root.
  @Test(
    .enabled(
      if: ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true",
      "writes into the system's store; runs on GitHub's Mac"))
  func theStoreSaysWhatChangedBeforeSomebodyLooked() throws {
    let name = "State:/Network/Interface/xinutest0/Link"
    func store(_ words: String) throws {
      let (process, words) = (Process(), Data("\(words)\nquit\n".utf8))
      let input = Pipe()
      process.executableURL = URL(filePath: "/usr/bin/sudo")
      process.arguments = ["-n", "/usr/sbin/scutil"]
      (process.standardInput, process.standardOutput) = (input, FileHandle.nullDevice)
      try process.run()
      try input.fileHandleForWriting.write(contentsOf: words)
      try input.fileHandleForWriting.close()
      process.waitUntilExit()
      #expect(process.terminationStatus == 0)
    }
    let notes = SystemNotes(watching: name)
    #expect(notes.hasBroken() == false)
    // Down and up again before anybody looks.
    try store("d.init\nd.add Active # 1\nset \(name)")
    try store("remove \(name)")
    #expect(notes.hasBroken() == true)
    #expect(notes.hasBroken() == false, "it is said once")
  }
}

private final class Counter: @unchecked Sendable {
  private var last = 0
  func next() -> Int {
    last += 1
    return last
  }
}
