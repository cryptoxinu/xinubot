import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore
import XinuVerify

@testable import XinuSync

/// The phone is never assumed to be on the host's network.
@MainActor @Suite struct NetworkTests {
  let daemon = FakeDaemon(host: "bots.private.example.net")

  @Test func theHostIsReachedOnlyByItsPrivateName() async throws {
    let asked = Mutex<Set<HostPlace>>([])
    let names: Ways = { [daemon] place, _ in
      asked.withLock { _ = $0.insert(place) }
      return daemon.transport
    }
    await daemon.add(thread: plainThread())
    let client = Client(
      platform: Platform(
        keys: SoftwareVault(), mirror: MemoryVault(), notifier: TestNotifier(), links: TestLinks(),
        session: TestSession()),
      identities: MemoryIdentityStore(), transport: names, clock: QuickClock())
    await client.start()
    #expect(asked.withLock { $0.isEmpty })
    client.beginPairing(.first)
    let pairing = try #require(client.pairing)
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    guard case .open(let workspace) = client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { workspace.link.isLive }
    let file = try await workspace.attach(Data("a".utf8), name: "a.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("sent") { try await workspace.store.outbox().isEmpty }
    // Nor is another way looked for when it is silent.
    await daemon.turn { $0.unreachable = .hostSilent }
    await daemon.cut()
    try await eventually("silent") {
      if case .hostSilent = workspace.link { true } else { false }
    }
    #expect(asked.withLock { $0 } == [.name("bots.private.example.net")])
    await workspace.close()
  }

  @Test func fromWiFiToCellularInTheMiddleOfAStream() async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    func reply(_ text: String) async {
      let id = await daemon.id("msg")
      await daemon.add(
        message: MessageRecord(
          id: id, threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: text))], origin: .agent, createdAt: Date().millis))
    }
    for n in 0..<6 {
      await reply("before \(n)")
      // The old way is gone and nobody says so: no error, no end, only silence. An answer is lost with it.
      await daemon.turn {
        $0.loseStreams()
        $0.loseAnswers = n.isMultiple(of: 2) ? 1 : 0
      }
      // Every second time the owner only reads, so nothing of theirs finds out that the stream is dead.
      let speaks = n.isMultiple(of: 2)
      if speaks { try await workspace.say("mine \(n)") }
      await reply("between \(n)")
      daemon.way.change()
      await reply("after \(n)")
      try await eventually("round \(n)") {
        let texts = try await workspace.texts()
        return texts.contains("after \(n)") && (!speaks || (!speaks || texts.contains("mine \(n)")))
          && workspace.link.isLive
      }
    }
    let texts = try await workspace.texts()
    #expect(texts.count == 21 && Set(texts).count == 21)
    #expect(try await workspace.store.outbox().isEmpty)
    let expected = await daemon.messages.map(\.id).sorted()
    #expect(try await workspace.store.thread(thread, limit: 1000).messages.map(\.id) == expected)
    await workspace.close()
  }

  /// The phone has internet and the way to the host is down. That is told apart from a phone without internet.
  @Test func internetWithoutAWayToTheHost() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .hostSilent }
    daemon.way.change(to: .unreachable)
    try await eventually("no way answers") { workspace.link == .unreachable }
    // A way answers, and the computer is not there: that says since when.
    daemon.way.change()
    try await eventually("the computer is quiet") {
      if case .hostSilent(let last) = workspace.link { last > .distantPast } else { false }
    }
    daemon.way.change(to: .signInPage)
    try await eventually("a page to sign in") { workspace.link == .signInPage }
    // The tries end the same way as before. The device itself knows why.
    daemon.way.change(to: .noInternet)
    try await eventually("no internet") { workspace.link == .noInternet }
    await daemon.turn { $0.unreachable = nil }
    daemon.way.change()
    try await eventually("connected") { workspace.link.isLive }
    await workspace.close()
  }

  /// Over the link a device that was revoked gets no request through, so the refusal that wipes it comes another way.
  @Test func aCallThatIsClosedWipesOnlyWithTheWordOfThePinnedKey() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    for word in [nil, "", await FakeDaemon().goneWord("dev_1"), await daemon.goneWord("dev_2")] {
      await daemon.turn { $0.unreachable = .notListed(word: word) }
      await daemon.cut()
      try await eventually("not on the list") { workspace.link == .notListed }
      await daemon.turn { $0.unreachable = nil }
      daemon.way.change()
      try await eventually("connected") { workspace.link.isLive }
    }
    let word = await daemon.goneWord("dev_1")
    await daemon.turn { $0.unreachable = .notListed(word: word) }
    await daemon.cut()
    try await eventually("wiped") {
      if case .unpaired = device.client.phase { device.client.wasRevoked } else { false }
    }
  }

  /// Nobody waits for the next try when the network is back.
  @Test func aNetworkThatIsBackIsUsedAtOnce() async throws {
    let device = try await Device(daemon, id: "dev_1", clock: SleepingClock())
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .noInternet }
    await daemon.cut()
    try await eventually("cut") { !workspace.link.isLive }
    await daemon.turn { $0.unreachable = nil }
    try await eventually("live") {
      daemon.way.change()
      return workspace.link.isLive
    }
    await workspace.close()
  }
}

/// Never wakes anybody.
private struct SleepingClock: Clock {
  var now: ContinuousClock.Instant { .now }
  var minimumResolution: Duration { .zero }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    try await Task.sleep(for: .seconds(3600))
  }
}
