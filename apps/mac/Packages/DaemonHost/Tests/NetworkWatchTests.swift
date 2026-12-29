import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

private final class Network: NetworkReading {
  let now = Mutex<NetworkFacts?>(nil)
  private let pair = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
  func facts() -> NetworkFacts? { now.withLock { $0 } }
  func changes() -> AsyncStream<Void> { pair.stream }
  func moves(to facts: NetworkFacts?) {
    now.withLock { $0 = facts }
    pair.continuation.yield()
  }
}

private let home = NetworkFacts(
  proof: .hardware("02:00:00:00:00:01"), subnet: "192.0.2.0/24",
  prefixes: ["fd00:1::/64", "2001:db8:1::/64"],
  link: .wifi, since: Date(timeIntervalSince1970: 1_800_000_000),
  waysOut: ["192.0.2.1", "fe80::1%en0"])
private func changed(_ change: (inout NetworkFacts) -> Void) -> NetworkFacts {
  var facts = home
  change(&facts)
  return facts
}

@Suite("house.mark") struct NetworkWatchTests {
  private let key = Data(repeating: 7, count: 32)

  @Test func noDiscoveryIsDifferentFromAnOfflineMac() {
    let off = NetworkWatch(NoNetwork(), key: { Data() }, clock: TestClock())
    #expect(off.seen().discoveryOff == true)
    let offline = NetworkWatch(Network(), key: { Data() }, clock: TestClock())
    #expect(offline.seen().discoveryOff == nil)
  }

  @Test func theMarkIsOfTheHomeAndNotOfTheDay() {
    let mark = NetworkWatch.mark(of: home, key: key)
    // With other words each home that said yes would be a strange one.
    #expect(mark == "FPsUAaDEnCx1lig1XNXH4TTH7fqXz4_Ie2BSSD13Niw")
    // Another way in, another day, the prefix of the provider, and the one that a speaker brings and takes away again.
    for same in [
      changed {
        $0.link = .ethernet
        $0.since = .now
      }, changed { $0.prefixes = ["2001:db8:2::/64", "fd00:1::/64"] },
      changed { $0.prefixes = ["fd00:2::/64", "fd00:1::/64"] }, changed { $0.prefixes = [] },
      changed { $0.proof = .hardware("02:00:00:00:00:01".uppercased()) },
    ] { #expect(NetworkWatch.mark(of: same, key: key) == mark) }
    for other in [
      changed { $0.proof = .hardware("02:00:00:00:00:02") },
      changed { $0.subnet = "198.51.100.0/24" },
    ] { #expect(NetworkWatch.mark(of: other, key: key) != mark) }
    #expect(NetworkWatch.mark(of: home, key: Data(repeating: 8, count: 32)) != mark)
  }

  /// R-628, point 9: the daemon has to know it, for such a yes ends with the connection.
  @Test func aMarkOfThisConnectionAloneSaysSo() {
    let network = Network()
    let watch = NetworkWatch(network, key: { [key] in key }, clock: TestClock())
    let lasting: [NetworkProof] = [
      home.proof, .address("fe80::9"),
      .ownNetworks(["fd00:1::/64"], router: "192.0.2.1"),
    ]
    for proof in lasting {
      network.now.withLock { $0 = changed { $0.proof = proof } }
      #expect(watch.seen().mark?.passing == nil)
    }
    network.now.withLock { $0 = changed { $0.proof = .connection("one") } }
    #expect(watch.seen().mark?.passing == true)
  }

  @Test func theDaemonHearsOfAnotherNetworkWithinFiveSecondsAndOfTheSameOneNotAgain() async throws {
    let (network, clock) = (Network(), TestClock())
    let told = Mutex<[String?]>([])
    let isThere = Mutex(false)
    let watch = NetworkWatch(network, key: { [key] in key }, clock: clock)
    network.now.withLock { $0 = home }
    await watch.begin { seen in
      guard isThere.withLock({ $0 }) else { return false }
      told.withLock { $0.append(seen.mark?.mark) }
      return true
    }
    let first = try #require(watch.seen().mark)
    #expect(first.link == .wifi && first.since == 1_800_000_000_000)
    isThere.withLock { $0 = true }
    await watch.greeted()
    await until { told.withLock { $0 } == [first.mark] }

    func passes() async {
      await until { clock.waits(NetworkWatch.settles) }
      clock.advance(NetworkWatch.settles)
    }
    #expect(NetworkWatch.settles < 5)
    network.moves(to: changed { $0.since = .now })
    await passes()
    network.moves(to: nil)
    await passes()
    await until { told.withLock { $0.count } == 2 }
    #expect(told.withLock { $0 } == [first.mark, nil])
    network.moves(to: home)
    await passes()
    await until { told.withLock { $0 } == [first.mark, nil, first.mark] }
    // The next daemon knows nothing yet.
    await watch.greeted()
    await until { told.withLock { $0.count } == 4 }
  }

  @Test func theWaysOutAreToldAtOnceAndAtEachChange() async throws {
    let (network, clock) = (Network(), TestClock())
    let told = Mutex<[[String]?]>([])
    let watch = NetworkWatch(network, key: { [key] in key }, clock: clock)
    network.now.withLock { $0 = home }
    await watch.leaves { ways in told.withLock { $0.append(ways) } }
    await watch.begin { _ in true }
    #expect(told.withLock { $0 } == [home.waysOut])
    // Nobody advances the clock here: this does not wait until the network has settled.
    network.moves(to: changed { $0.waysOut = ["192.0.2.2"] })
    await until { told.withLock { $0.count } == 2 }
    network.moves(to: changed { $0.waysOut = nil })
    await until { told.withLock { $0.count } == 3 }
    network.moves(to: nil)
    await until { told.withLock { $0.count } == 4 }
    #expect(told.withLock { $0 } == [home.waysOut, ["192.0.2.2"], nil, nil])
    clock.advance(NetworkWatch.settles)
    // Another router address of the same home is no other home.
    let same = changed { $0.waysOut = [] }
    #expect(NetworkWatch.mark(of: same, key: key) == NetworkWatch.mark(of: home, key: key))
  }

  @Test func aDaemonThatDidNotAnswerIsToldAgain() async throws {
    let (network, clock) = (Network(), TestClock())
    let tries = Mutex(0)
    network.now.withLock { $0 = home }
    let watch = NetworkWatch(network, key: { [key] in key }, clock: clock)
    await watch.begin { _ in
      let n = tries.withLock { tries in
        tries += 1
        return tries
      }
      if n == 1 { throw HelperFailure(.timeout, "late") }
      return true
    }
    await watch.greeted()
    await until { clock.waits(NetworkWatch.rest) }
    clock.advance(NetworkWatch.rest)
    await until { tries.withLock { $0 } == 2 }
  }

  /// Opening the Keychain changes nothing about the network, so nobody would say it.
  @Test func withALockedKeychainItIsNotKnownYetAndTriedAgain() async throws {
    let (network, clock) = (Network(), TestClock())
    let isLocked = Mutex(true)
    let told = Mutex<[NetworkSeen]>([])
    let watch = NetworkWatch(
      network,
      key: { [key] in
        if isLocked.withLock({ $0 }) { throw HelperFailure(.hostLocked, "locked") }
        return key
      }, clock: clock)
    // Without a connection there is no question.
    #expect(watch.seen() == NetworkSeen() && watch.now() == NetworkNow())
    network.now.withLock { $0 = home }
    #expect(watch.seen() == NetworkSeen(unknown: true))
    #expect(watch.now() == NetworkNow(isUnsure: true), "and no home either")
    await watch.begin { seen in
      told.withLock { $0.append(seen) }
      return true
    }
    await watch.greeted()
    for _ in 0..<2 {
      await until { clock.waits(NetworkWatch.rest) }
      clock.advance(NetworkWatch.rest)
    }
    await until { clock.waits(NetworkWatch.rest) }
    #expect(told.withLock { $0 } == [NetworkSeen(unknown: true)], "it is said once")
    isLocked.withLock { $0 = false }
    clock.advance(NetworkWatch.rest)
    await until { told.withLock { $0.count } == 2 }
    #expect(told.withLock { $0.last } == watch.seen())
    #expect(watch.seen().mark?.mark == NetworkWatch.mark(of: home, key: key))
  }

  @Test func whatMayBeReachedIsOfTheNetworkWithThatMark() {
    let network = Network()
    let place = HomeFacts(interface: "en0", v4: nil, v6: nil, prefixes: [], routes: [])
    let facts = changed { $0.home = place }
    network.now.withLock { $0 = facts }
    let watch = NetworkWatch(network, key: { [key] in key }, clock: TestClock())
    let mark = NetworkWatch.mark(of: facts, key: key)
    #expect(watch.now() == NetworkNow(mark: mark, home: place, waysOut: facts.waysOut))
  }

  /// A daemon of another version, or one that only says what is wrong: the same word every five seconds helps nobody.
  @Test(arguments: [ErrorCode.unsupported, .invalidArgument])
  func aDaemonThatDoesNotKnowTheWordHearsItOnce(code: ErrorCode) async throws {
    let (network, clock) = (Network(), TestClock())
    let told = Mutex<[String?]>([])
    network.now.withLock { $0 = home }
    let watch = NetworkWatch(network, key: { [key] in key }, clock: clock)
    await watch.begin { seen in
      told.withLock { $0.append(seen.mark?.mark) }
      throw HelperFailure(code, "no such operation")
    }
    await watch.greeted()
    await until { told.withLock { $0.count } == 1 }
    // Asked once more it says nothing, and it waits for nothing.
    network.moves(to: changed { $0.since = .now })
    await until { clock.waits(NetworkWatch.settles) }
    #expect(!clock.waits(NetworkWatch.rest))
    clock.advance(NetworkWatch.settles)
    // Another network is another word, and so is the first one of the next daemon.
    network.moves(to: nil)
    await until { clock.waits(NetworkWatch.settles) }
    clock.advance(NetworkWatch.settles)
    await until { told.withLock { $0.count } == 2 }
    #expect(told.withLock { $0.last } == .some(nil))
    await watch.greeted()
    await until { told.withLock { $0.count } == 3 }
  }
}
