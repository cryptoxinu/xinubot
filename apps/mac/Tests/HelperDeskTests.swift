import DaemonHost
import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol
import XinuSecurity
import XinuSync

@testable import XinuHost

private struct LakeNetwork: NetworkReading {
  func facts() -> NetworkFacts? {
    NetworkFacts(
      proof: .hardware("02:00:00:00:00:07"), subnet: "192.0.2.0/24", prefixes: [], link: .wifi,
      since: Date(timeIntervalSince1970: 1_800_000_000), waysOut: [])
  }
  func changes() -> AsyncStream<Void> { AsyncStream { $0.finish() } }
}

private struct NoLink: OfferPlace {
  let link = OfferedLink(id: String(repeating: "a", count: 43), relays: [])
  func next() async -> (any Transport)? { nil }
  func close() {}
}

private final class Kept: Sendable {
  let isOn = Mutex(true)
  var asSwitch: HelperDesk.Switch {
    .init(isOn: { self.isOn.withLock { $0 } }, set: { new in self.isOn.withLock { $0 = new } })
  }
}

@MainActor @Suite("helper.desk", .timeLimit(.minutes(1))) struct HelperDeskTests {
  private let kept = Kept()
  private let identities = MemoryIdentityStore()

  /// A build without a profile for the program, as every one is until the house is measured at the server.
  private func house() -> HelperHouse {
    let data = URL.forTests.appending(path: "xt-\(UUID().uuidString.suffix(12))")
    return HelperHouse(
      data: data.appending(path: "helper"), vault: MemoryVault(), plan: { nil }, isOurs: { true },
      run: RunFolder(data: data), table: SystemProcesses(), clock: TestClock(),
      network: LakeNetwork(), log: { _ in })
  }
  private func desk() -> HelperDesk {
    let work = HouseWork(house: house(), isOn: kept.asSwitch.isOn)
    return HelperDesk(
      mac: HelperMac(
        name: "Lake Mac", version: "1.0", identities: identities, vault: SoftwareVault(),
        transport: { _, _ in nil }, place: { _ in NoLink() }, work: work), house: kept.asSwitch)
  }

  @Test func itIsOffUntilItHasRunBetweenTwoMacs() { #expect(!HelperDesk.isOpen) }

  @Test func theBotLearnsWhatThisMacDoesAndNothingElseIsDone() async throws {
    let work = HouseWork(house: house(), isOn: kept.asSwitch.isOn)
    let can = try fromJSON(
      NodeCapabilities.self, try await work.answer(.nodeCapabilities, .object([:])).get())
    #expect(can.namespaces.map(\.name) == ["house"] && can.namespaces[0].switchOn)
    // The very words that the daemon looks for. With one of them missing this Mac counts as one that cannot help.
    let words = ["house_mark", "house_say", "house_start", "house_stop"]
    #expect(can.namespaces[0].operations == words)
    // The key of the marks comes with the pairing. Before that nobody can say which network this is.
    #expect(await work.network() == NetworkSeen(unknown: true))
    let trust: JSONObject = [
      "network": .string(Data(repeating: 7, count: 32).base64EncodedString()),
      "approvals": .object(["epoch": .integer(1), "keys": .array([])]),
    ]
    try await work.receiveTrust(JSONEncoder().encode(trust), host: "test")
    let seen = try fromJSON(
      NetworkSeen.self, try await work.answer(.nodeHouseMark, .object([:])).get())
    #expect(seen.mark != nil)
    #expect(await work.network() == seen)
    // Its files, its health, its secrets, its screen: whatever that bot asks for.
    for method in HelperMethod.allCases
    where method != .nodeCapabilities && !HouseWork.operations.values.contains(method) {
      let answer = await work.answer(method, .object([:]))
      #expect(answer == .failure(.init(.unsupported, "this Mac does not offer that")), "\(method)")
    }
    let wrong = await work.answer(.nodeHouseStart, .object(["run": .string("x")]))
    #expect(throws: HelperRefusal.self) { try wrong.get() }
  }

  @Test func turnedOffHereItIsThereForNoHouse() async throws {
    let desk = desk()
    #expect(desk.isThereForHouse)
    await desk.setsHouse(false)
    #expect(!desk.isThereForHouse && !kept.isOn.withLock { $0 })
    let work = HouseWork(house: house(), isOn: kept.asSwitch.isOn)
    let can = try fromJSON(
      NodeCapabilities.self, try await work.answer(.nodeCapabilities, .object([:])).get())
    #expect(can.namespaces.allSatisfy { !$0.switchOn })
    #expect(await work.network() == NetworkSeen())
    let start = NodeHouseStart(run: 1, mark: String(repeating: "m", count: 43))
    guard case .failure(let why) = await work.answer(.nodeHouseStart, try jsonValue(start)) else {
      throw CancellationError()
    }
    #expect(why.code == .policyBlocked)
  }

  /// The menu asks again and again, and after a Stop at this Mac there is no line.
  @Test func itRunsOnlyWhileThisMacIsNotStopped() async throws {
    let desk = desk()
    await desk.runs(true)
    #expect(desk.mac.state == .alone && !desk.mac.isPaired)
    desk.mac.offer()
    #expect(desk.mac.offering != nil)
    await desk.runs(false)
    #expect(desk.mac.offering == nil && identities.load() == nil)
  }

  @Test func eachStateHasOneSentenceOfItsOwn() {
    let states: [HelperMac.State] = [
      .alone, .connecting, .connected, .away, .noInternet, .notVerified, .clock(90), .tooOld(.app),
      .tooOld(.daemon), .removed, .unreadable,
    ]
    #expect(Set(states.map { HelperDesk.words($0) }).count == states.count)
  }
}
