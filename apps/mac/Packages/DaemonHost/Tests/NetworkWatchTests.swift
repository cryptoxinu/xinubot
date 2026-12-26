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

  @Test func theMarkIsOfTheHomeAndNotOfTheDay() {
    let mark = NetworkWatch.mark(of: home, key: key)
    // The very words of R-464: with others each home that said yes would be a strange one.
    #expect(mark == "aR-FlMzeAGsexlKYOwZsjyLjoeXwZtHIPb-z-7I1yrY")
    // Another way in, another day, the order in which the system names them, and the prefix of the provider.
    for same in [
      changed {
        $0.link = .ethernet
        $0.since = .now
      }, changed { $0.prefixes = ["2001:db8:2::/64", "FD00:1::/64"] },
      changed { $0.proof = .hardware("02:00:00:00:00:01".uppercased()) },
    ] { #expect(NetworkWatch.mark(of: same, key: key) == mark) }
    for other in [
      changed { $0.proof = .hardware("02:00:00:00:00:02") },
      changed { $0.subnet = "198.51.100.0/24" },
      changed { $0.prefixes = ["fd00:2::/64"] },
    ] { #expect(NetworkWatch.mark(of: other, key: key) != mark) }
    #expect(NetworkWatch.mark(of: home, key: Data(repeating: 8, count: 32)) != mark)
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
    let first = try #require(await watch.mark())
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

  @Test func withALockedKeychainNobodySaysWhichNetworkItIs() async {
    let network = Network()
    network.now.withLock { $0 = home }
    let watch = NetworkWatch(
      network, key: { throw HelperFailure(.hostLocked, "locked") }, clock: TestClock())
    #expect(await watch.mark() == nil)
  }
}
