import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

@testable import XinuSync

/// Where the new Mac could be called, one for each code.
private final class Places: Sendable {
  private let all = Mutex<[FakePlace]>([])
  let hasWay = Mutex(true)
  var last: FakePlace? { all.withLock { $0.last } }
  func open(_ secret: Data) throws -> any OfferPlace {
    guard hasWay.withLock({ $0 }) else { throw TransportError.noInternet }
    let place = FakePlace(secret: secret)
    all.withLock { $0.append(place) }
    return place
  }
}

/// A Mac that is paired with nothing yet.
@MainActor
private struct NewMac {
  let host: FakeDaemon
  let vault: SoftwareVault
  let identities: MemoryIdentityStore
  let end = End()
  let clock = HoldingClock()
  let places = Places()
  let client: Client

  init(_ host: FakeDaemon, biometry: Biometry = .touchID, hasHost: Bool = false) {
    self.init(host, SoftwareVault(biometry: biometry), MemoryIdentityStore(), hasHost)
  }

  private init(
    _ host: FakeDaemon, _ vault: SoftwareVault, _ identities: MemoryIdentityStore, _ hasHost: Bool
  ) {
    (self.host, self.vault, self.identities) = (host, vault, identities)
    let places = places
    client = Client(
      platform: Platform(
        keys: EndingKeys(inner: vault, end: end), mirror: MemoryVault(), notifier: TestNotifier(),
        links: TestLinks(), session: TestSession()),
      identities: EndingIdentities(inner: identities, end: end),
      transport: { place, _ in
        place == .link(FakeDaemon.place) ? host.transport : nil
      },
      offers: OfferWays(place: { try places.open($0) }, hasHost: { hasHost }), clock: clock)
  }

  func relaunched() -> NewMac { NewMac(host, vault, identities, false) }

  var step: Offering.Step? { client.offering?.step }
  var isShown: Bool { if case .shown? = step { true } else { false } }
  var hasNoKeys: Bool {
    vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty && $0.link.isEmpty }
  }

  /// The time of the code stands still until a test lets it go.
  func begin() -> Client.PairingStart {
    clock.holdsNext(.milliseconds(OfferCode.life))
    return client.beginOffer(name: "Desk Mac")
  }

  func shownCode() async throws -> OfferCode {
    try await eventually("a code") { isShown }
    guard case .shown(let text, _)? = step else { throw NotOpen(phase: "\(client.phase)") }
    return try #require(OfferCode(scanned: text))
  }

  /// The owner's iPhone has said yes, and the host calls.
  func letIn(_ code: OfferCode) async {
    await host.letIn(code, by: FakeDaemon.place)
    places.last?.call(host.transport)
  }
}

@MainActor @Suite struct OfferTests {
  private let host = FakeDaemon()

  @Test func aHostThatProvesItselfGetsTheMac() async throws {
    let mac = NewMac(host)
    await mac.client.start()
    #expect(mac.begin() == .begun)
    #expect(mac.client.beginPairing(.first) == .busy)
    let code = try await mac.shownCode()
    #expect(code.offer.kind == .mac && code.offer.name == "Desk Mac" && !code.offer.hostInstalled)
    #expect(code.offer.approvePub != nil && mac.client.offering?.willApprove == true)
    #expect(code.offer.link == mac.places.last?.link)
    #expect(code.offer.expiresAt - code.offer.issuedAt == OfferCode.life)
    // It calls while the owner is still asked, and hears that the Mac waits.
    await host.turn { $0.isStillAsked = true }
    mac.places.last?.call(host.transport)
    try await eventually("it was called") { await host.greetings > 0 }
    #expect(mac.isShown)
    await host.letIn(code, by: FakeDaemon.place)
    try await eventually("open") { (try? opened(mac.client)) != nil }
    let identity = try #require(try? mac.identities.identity())
    #expect(identity.daemonPub == host.publicKey && identity.place == .link(FakeDaemon.place))
    #expect(identity.isBound && mac.client.offering == nil)
    // Under the name of the daemon and no other.
    mac.vault.state.withLock {
      #expect(
        Array($0.device.keys) == [identity.keys] && Array($0.approval.keys) == [identity.keys])
      #expect(Array($0.link.keys) == [identity.keys])
    }
    let workspace = try opened(mac.client)
    try await eventually("live") { workspace.link.isLive }
    #expect(workspace.canApprove)
    await workspace.close()
  }

  /// Both apps and the host. The phone reads the code, the owner signs once, and the Mac believes the host that calls.
  @Test func thePhoneLetsTheMacIn() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let phone = Phone([host], folder: folder)
    await phone.client.start()
    let there = try await phone.pair(.first, host)
    let mac = NewMac(host)
    await mac.client.start()
    _ = mac.begin()
    let code = try await mac.shownCode()
    try await there.letIn(code, reason: "Let it in")
    #expect(phone.vault.state.withLock { $0.prompts } == ["Let it in"])
    // The secret of the code stays between the two of them.
    let sent = try #require(await host.seen.first { $0.path == "/devices/enrol" })
    let request = try JSONDecoder().decode(EnrolRequest.self, from: sent.body)
    #expect(request.hostTag == code.tag(for: host.publicKey) && request.proof == code.offer.proof)
    let secret = try #require(
      try JSONDecoder().decode(JSONObject.self, from: Data(code.text().utf8))["secret"])
    guard case .string(let word) = secret else { throw CancellationError() }
    #expect(!String(decoding: sent.body, as: UTF8.self).contains(word))

    mac.places.last?.call(host.transport)
    try await eventually("open") { (try? opened(mac.client)) != nil }
    #expect((try? mac.identities.identity())?.daemonPub == host.publicKey)
    // The code is used up, whoever scans it again.
    do {
      try await there.letIn(code, reason: "Let it in")
      Issue.record("a code that was used counts again")
    } catch DaemonError.refused(let body) { #expect(body.code == .conflict) }
    try await opened(mac.client).close()
    await there.close()
  }

  /// Whoever learns the way to the Mac can call it. Without the secret of the code that is worth nothing.
  @Test func aStrangerIsNotBelieved() async throws {
    let mac = NewMac(host)
    await mac.client.start()
    _ = mac.begin()
    let code = try await mac.shownCode()
    await host.turn { $0.falseProof = .forged }
    await mac.letIn(code)
    try await eventually("it says so") { mac.step == .failed(.wrongKey) }
    #expect(mac.hasNoKeys && mac.identities.load() == nil)
    #expect(await host.seen.allSatisfy { $0.path == "/pair/status" })
    await mac.client.endOffer()
    #expect(mac.client.offering == nil)
  }

  @Test func aCallThatEndsLeavesTheCode() async throws {
    let mac = NewMac(host)
    await mac.client.start()
    _ = mac.begin()
    let code = try await mac.shownCode()
    let gone = FakeDaemon(host: "gone.example.net")
    await gone.turn { $0.unreachable = .hostSilent }
    mac.places.last?.call(gone.transport)
    await mac.letIn(code)
    try await eventually("open") { (try? opened(mac.client)) != nil }
    try await opened(mac.client).close()
  }

  @Test func aCodeRunsOutWithItsKeys() async throws {
    let mac = NewMac(host)
    await mac.client.start()
    _ = mac.begin()
    let first = try await mac.shownCode()
    try await eventually("its time runs") { mac.clock.isHolding }
    mac.clock.letGo()
    try await eventually("over") { mac.step == .over }
    #expect(mac.hasNoKeys && mac.identities.load() == nil)
    mac.clock.holdsNext(.milliseconds(OfferCode.life))
    mac.client.offering?.show()
    let second = try await mac.shownCode()
    #expect(second.offer.offerId != first.offer.offerId)
    #expect(second.offer.signPub != first.offer.signPub && second.offer.link != first.offer.link)
    await mac.client.endOffer()
    #expect(mac.client.offering == nil && mac.hasNoKeys && mac.identities.load() == nil)
  }

  /// Where Xinu Host runs, or without a finger to ask for, the Mac asks for no right to approve.
  @Test(arguments: [(Biometry.touchID, true), (.none, false)])
  func aMacThatCannotApproveSaysSo(_ biometry: Biometry, _ hasHost: Bool) async throws {
    let mac = NewMac(host, biometry: biometry, hasHost: hasHost)
    await mac.client.start()
    _ = mac.begin()
    let offer = try await mac.shownCode().offer
    #expect(offer.approvePub == nil && offer.hostInstalled == hasHost)
    #expect(mac.client.offering?.willApprove == false && mac.client.offering?.hasHost == hasHost)
    #expect(mac.vault.state.withLock { $0.approval.isEmpty })
    await mac.client.endOffer()
  }

  @Test func theReasonIsTold() async throws {
    let mac = NewMac(host)
    await mac.client.start()
    mac.places.hasWay.withLock { $0 = false }
    _ = mac.begin()
    try await eventually("no way") { mac.step == .failed(.noWay) }
    #expect(mac.hasNoKeys)
    mac.places.hasWay.withLock { $0 = true }

    mac.client.offering?.show()
    var code = try await mac.shownCode()
    await host.turn {
      $0.refusalsAreSigned = false
      $0.refusals["/pair/status"] = ErrorBody(
        code: .unauthenticated, message: "", retryable: false,
        details: ["now": .integer(Int64(Date(timeIntervalSinceNow: 300).millis))])
    }
    await mac.letIn(code)
    try await eventually("the clock") { mac.step == .failed(.clock) }

    await host.turn {
      ($0.refusals, $0.refusalsAreSigned) = ([:], true)
      $0.range = ProtocolRange(min: ProtocolRange.own.max + 1, max: ProtocolRange.own.max + 2)
    }
    mac.clock.letGo()
    mac.clock.holdsNext(.milliseconds(OfferCode.life))
    mac.client.offering?.show()
    code = try await mac.shownCode()
    await mac.letIn(code)
    try await eventually("too old") { mac.step == .failed(.tooOld(.app)) }
    await mac.client.endOffer()
  }

  /// The app ends before one of its writes. The next start finds a whole pairing or nothing at all.
  @Test(arguments: 0..<8) func anEndAtAnyStepLeavesNoKeys(_ steps: Int) async throws {
    let mac = NewMac(host)
    await mac.client.start()
    mac.end.after(steps)
    _ = mac.begin()
    try await eventually("a code or the end") { mac.isShown || mac.end.came }
    if mac.isShown { await mac.letIn(try await mac.shownCode()) }
    try await eventually("the end") { mac.end.came }
    let next = mac.relaunched()
    await next.client.start()
    if let identity = try? mac.identities.identity() {
      let workspace = try opened(next.client)
      mac.vault.state.withLock { #expect(Array($0.device.keys) == [identity.keys]) }
      await workspace.close()
    } else {
      #expect(next.hasNoKeys && mac.identities.load() == nil)
      guard case .unpaired = next.client.phase else {
        Issue.record("\(next.client.phase)")
        return
      }
    }
  }
}
