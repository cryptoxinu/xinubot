import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost
@testable import HelperCore

private final class Vault: SecretVault {
  let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  let cannotDelete = Mutex(false)
  func delete(_ name: String) throws {
    if cannotDelete.withLock({ $0 }) { throw CocoaError(.fileWriteNoPermission) }
    items.withLock { _ = $0.removeValue(forKey: name) }
  }
  func list() throws -> [StoredSecret] {
    items.withLock { $0.keys.sorted().map { StoredSecret(name: $0, changed: nil) } }
  }
}

private final class Lake: NetworkReading {
  static let facts = NetworkFacts(
    proof: .hardware("02:00:00:00:00:07"), subnet: "192.0.2.0/24", prefixes: [], link: .wifi,
    since: Date(timeIntervalSince1970: 1_800_000_000), waysOut: ["192.0.2.1"])
  let now = Mutex<NetworkFacts?>(Lake.facts)
  private let pair = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
  func facts() -> NetworkFacts? { now.withLock { $0 } }
  func changes() -> AsyncStream<Void> { pair.stream }
  func moves(to facts: NetworkFacts?) {
    now.withLock { $0 = facts }
    pair.continuation.yield()
  }
}

private struct Bench {
  let clock = TestClock()
  let launcher = StubLauncher()
  let vault = Vault()
  let network = Lake()
  let scratch: Scratch
  let run: RunFolder
  let house: HelperHouse
  let heard = Heard()
  final class Heard: Sendable { let all = Mutex<[HelperHouse.Word]>([]) }

  init(hasProfile: Bool = true) throws {
    scratch = try Scratch()
    let data = scratch.url.appending(path: "helper")
    run = RunFolder(data: scratch.url)
    var parts = HouseKeeper.Parts(
      plan: {
        hasProfile
          ? LaunchPlan(house: ["/bin/x", "house"], profile: "(version 1)", data: data) : nil
      }, isOurs: { true }, secrets: Secrets(vault: vault), run: run, table: launcher.table,
      clock: clock, network: { NetworkNow() }, approvals: { HouseApprovals(HelperState()) },
      log: { _ in })
    parts.launcher = launcher
    house = HelperHouse(data: data, vault: vault, network: network, parts)
  }

  func begin() async {
    let bundle: JSONObject = [
      "network": .string(Data(repeating: 7, count: 32).base64EncodedString()),
      "approvals": .object(["epoch": .integer(1), "keys": .array([])]),
    ]
    do { try await house.receiveTrust(JSONEncoder().encode(bundle), host: "test") } catch {
      Issue.record(error)
    }
    let heard = heard
    await house.began { word in heard.all.withLock { $0.append(word) } }
  }
  var mark: String { house.seen().mark?.mark ?? "" }
  var words: [HelperHouse.Word] { heard.all.withLock { $0 } }
  var roles: [String] { run.records().all.map(\.role) }
  /// What the program has in its hands.
  var program: LineChannel? { launcher.houses.withLock { $0.last?.daemon } }
  func refusal(_ number: Int, in mark: String) async -> ErrorCode? {
    do { try await house.start(number, in: mark) } catch { return (error as? HelperFailure)?.code }
    return nil
  }
}

@Suite("helper.house", .timeLimit(.minutes(1))) struct HelperHouseTests {
  @Test func theLinesOfTheProgramGoToTheBotAndBack() async throws {
    let b = try Bench()
    await b.begin()
    try await b.house.start(4, in: b.mark)
    #expect(b.launcher.count == 1 && b.roles == ["helper"])
    let program = try #require(b.program)
    for n in 0..<20 { program.send(Data(#"{"line":\#(n)}"#.utf8)) }
    let all = (0..<20).map { HelperHouse.Word.line(run: 4, #"{"line":\#($0)}"#) }
    await until {
      b.words.count { if case .line = $0 { true } else { false } } == 20
    }
    #expect(b.words.filter { if case .line = $0 { true } else { false } } == all)
    // The first line that it reads is already one of the bot: no word of a door comes before it.
    var asked = program.lines.makeAsyncIterator()
    await b.house.say(3, "of an earlier run")
    await b.house.say(4, "describe")
    #expect(await asked.next().map { String(decoding: $0, as: UTF8.self) } == "describe")
    try await b.house.stop()
    #expect(b.launcher.last.signals == [SIGTERM])
    await until { b.roles.isEmpty && b.words.contains(.ended(run: 4)) }
  }

  /// Nobody has to be there for this, neither at that Mac nor at the other one.
  @Test func withTheLineTheProgramEndsAndNothingStartsUntilTheBotIsBack() async throws {
    let b = try Bench()
    #expect(await b.refusal(1, in: b.mark) == .conflict)
    await b.begin()
    try await b.house.start(1, in: b.mark)
    await b.house.ended()
    #expect(b.launcher.last.signals == [SIGTERM])
    #expect(await b.refusal(2, in: b.mark) == .conflict)
    let before = b.words.count
    b.program?.send(Data("late".utf8))
    await b.begin()
    try await b.house.start(3, in: b.mark)
    #expect(b.launcher.count == 2)
    #expect(!b.words.dropFirst(before).contains { if case .line = $0 { true } else { false } })
    await b.house.ended()
  }

  @Test func onlyInTheNetworkThatWasSignedAndOnlyWithAProfile() async throws {
    let b = try Bench()
    await b.begin()
    #expect(await b.refusal(1, in: String(repeating: "o", count: 43)) == .conflict)
    #expect(b.launcher.count == 0)
    let none = try Bench(hasProfile: false)
    await none.begin()
    #expect(await none.refusal(1, in: none.mark) == .unsupported && none.launcher.count == 0)
    // After a Stop of the owner at this Mac nothing starts here for anybody.
    try b.run.markStopped()
    #expect(await b.refusal(2, in: b.mark) == .conflict && b.launcher.count == 0)
  }

  @Test func theBotHearsThatThisMacStandsElsewhere() async throws {
    let b = try Bench()
    await b.begin()
    await until { !b.words.isEmpty }
    #expect(b.words == [.network(b.house.seen())] && b.house.seen().mark != nil)
    b.network.moves(to: nil)
    await until { b.clock.waits(NetworkWatch.settles) }
    b.clock.advance(NetworkWatch.settles)
    await until { b.words.last == .network(NetworkSeen()) }
    await b.house.ended()
  }

  /// The two never end each other's program: this Mac may have a bot of its own with a house.
  @Test func aHouseOfThisMacsOwnBotRunsOn() async throws {
    let b = try Bench()
    let own = b.launcher.table
    own.rows.withLock { $0[70_000] = .init(start: 1, group: 70_000, obeys: [SIGTERM]) }
    _ = try b.run.add(pid: 70_000, role: HostChild.house.rawValue, group: true, own)
    await b.begin()
    try await b.house.start(1, in: b.mark)
    #expect(own.signals.withLock { $0.isEmpty } && b.roles.sorted() == ["helper", "house"])
    await b.house.ended()
  }

  @Test func removalHasToFinishBeforeAnotherGreeting() async throws {
    let b = try Bench()
    await b.begin()
    try b.vault.write("house.hap", Data([1]))
    b.vault.cannotDelete.withLock { $0 = true }
    await #expect(throws: CocoaError.self) { try await b.house.forget() }
    #expect(try b.vault.read("house.hap") != nil)
    b.vault.cannotDelete.withLock { $0 = false }
    await b.begin()
    #expect(try b.vault.read("house.hap") == nil)
    #expect(try b.vault.read("paired.approvals") != nil)
    await b.house.ended()
  }

  @Test func withThePairingItsKeysAndFilesGo() async throws {
    let b = try Bench()
    await b.begin()
    try await b.house.start(1, in: b.mark)
    try b.vault.write("house.hap", Data([1]))
    let file = b.scratch.url.appending(path: "helper/house.json")
    try Data("{}".utf8).write(to: file)
    #expect(try b.vault.list().count == 3)
    try await b.house.forget()
    #expect(try b.vault.list().isEmpty && b.launcher.last.signals == [SIGTERM])
    #expect(!FileManager.default.fileExists(atPath: file.path(percentEncoded: false)))
    #expect(FileManager.default.fileExists(atPath: b.run.folder.path(percentEncoded: false)))
  }
}
