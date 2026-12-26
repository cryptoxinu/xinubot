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
final class Places: Sendable {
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

/// What Xinu Host on the same Mac was handed.
final class Desks: Sendable {
  private let all = Mutex<[FakeHostDesk]>([])
  let refusal = Mutex<OfferFailure?>(nil)
  /// Xinu Host is on this Mac.
  let isHere: Mutex<Bool>
  init(isHere: Bool) { self.isHere = Mutex(isHere) }
  var last: FakeHostDesk? { all.withLock { $0.last } }
  func open(_ offer: PairingOffer, _ secret: Data, _ host: FakeDaemon) throws -> any HostTalk {
    if let refusal = refusal.withLock({ $0 }) { throw refusal }
    let desk = FakeHostDesk(offer, secret, host)
    all.withLock { $0.append(desk) }
    return desk
  }
}

/// The host at the other end of the link. After a restore it is another one.
final class Road: Sendable {
  private let host: Mutex<FakeDaemon>
  init(_ host: FakeDaemon) { self.host = Mutex(host) }
  var transport: any Transport { host.withLock { $0 }.transport }
  func lead(to other: FakeDaemon) { host.withLock { $0 = other } }
}

/// A Mac that is paired with nothing yet.
@MainActor
struct NewMac {
  let host: FakeDaemon
  let vault: SoftwareVault
  let identities: MemoryIdentityStore
  let end = End()
  let clock = HoldingClock()
  let places = Places()
  let desks: Desks
  let road: Road
  let mirror: any MirrorVault
  let client: Client

  /// `folder`: where it keeps what outlives a pairing.
  init(
    _ host: FakeDaemon, biometry: Biometry = .touchID, hasHost: Bool = false, folder: URL? = nil
  ) {
    self.init(
      host, SoftwareVault(biometry: biometry), MemoryIdentityStore(), hasHost,
      folder.map { FolderVault(folder: $0) } ?? MemoryVault())
  }

  private init(
    _ host: FakeDaemon, _ vault: SoftwareVault, _ identities: MemoryIdentityStore, _ hasHost: Bool,
    _ mirror: any MirrorVault
  ) {
    (self.host, self.vault, self.identities) = (host, vault, identities)
    self.mirror = mirror
    (desks, road) = (Desks(isHere: hasHost), Road(host))
    let (places, desks, road) = (places, desks, road)
    client = Client(
      platform: Platform(
        keys: EndingKeys(inner: vault, end: end), mirror: mirror, notifier: TestNotifier(),
        links: TestLinks(), session: TestSession()),
      identities: EndingIdentities(inner: identities, end: end),
      transport: { place, _ in
        place == .link(FakeDaemon.place) ? road.transport : nil
      },
      offers: OfferWays(
        place: { try places.open($0) }, hasHost: { desks.isHere.withLock { $0 } },
        hand: { try desks.open($0, $1, host) }), clock: clock)
  }

  func relaunched() -> NewMac { NewMac(host, vault, identities, false, mirror) }

  var identity: Identity? { try? identities.identity() }
  var step: Offering.Step? { client.offering?.step }
  var isShown: Bool { if case .shown? = step { true } else { false } }
  /// The offer came to its end, good or bad, and nothing goes on behind it.
  var isThrough: Bool { if case .failed? = step { true } else { client.offering == nil } }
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

  /// The offer in the hands of Xinu Host on this Mac.
  func handed() async throws -> FakeHostDesk {
    if isShown { try await eventually("the time of the code runs") { clock.isHolding } }
    clock.letGo()
    clock.holdsNext(Offering.patience)
    let before = desks.last
    client.offering?.pairHere()
    try await eventually("Xinu Host has it") { desks.last !== before }
    return try #require(desks.last)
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
    try await eventually("open") {
      mac.client.offering == nil && (try? opened(mac.client)) != nil
    }
    let identity = try #require(try? mac.identities.identity())
    #expect(identity.daemonPub == host.publicKey && identity.place == .link(FakeDaemon.place))
    #expect(identity.isBound)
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

  /// Xinu Host is on this very Mac, and no iPhone can approve yet. Only two yeses pair.
  @Test func xinuHostOnTheSameMacLetsItIn() async throws {
    let mac = NewMac(host, hasHost: true)
    await mac.client.start()
    _ = mac.begin()
    let shown = try await mac.shownCode()
    #expect(mac.client.offering?.canPairHere == true)
    let desk = try await mac.handed()
    // Another offer than the one that was on the screen. Nobody dials for it, and it asks for no right to approve.
    #expect(desk.offer.offerId != shown.offer.offerId && desk.offer.signPub != shown.offer.signPub)
    #expect(desk.offer.approvePub == nil && desk.offer.link?.relays == [])
    #expect(desk.offer.hostInstalled && LinkKeys.isPublicKey(desk.offer.link?.id ?? ""))
    #expect(mac.step == .asking)
    desk.open()
    let digits = try #require(
      Wire.sixDigits(daemonPub: host.publicKey, signPub: desk.offer.signPub))
    try await eventually("the digits") { mac.step == .match(digits: digits) }
    mac.client.offering?.answer(match: true)
    // One word each.
    mac.client.offering?.answer(match: false)
    #expect(mac.step == .waiting && (try? mac.identities.identity()) == nil)
    await desk.confirm()
    try await eventually("open") { (try? opened(mac.client)) != nil }
    let said = try #require(desk.answers.first)
    #expect(desk.answers.count == 1 && desk.isClosed)
    #expect(verifySignature(said.body, said.signature, desk.offer.signPub))
    let answer = try JSONDecoder().decode(PairingAnswer.self, from: Data(said.body.utf8))
    #expect(answer.match && answer.daemonKeyHash == Wire.keyHash(host.publicKey))
    let identity = try #require(try? mac.identities.identity())
    #expect(identity.daemonPub == host.publicKey && identity.place == .link(FakeDaemon.place))
    #expect(try !opened(mac.client).canApprove)
    try await opened(mac.client).close()
  }

  /// One side alone, other digits, a false proof, a refusal and silence: nothing is pinned, and the keys are gone.
  @Test func anyOtherEndAtTheHostLeavesNothing() async throws {
    let mac = NewMac(host, hasHost: true)
    await mac.client.start()
    _ = mac.begin()
    _ = try await mac.shownCode()
    let ends = { (why: OfferFailure) in
      try await eventually("\(why)") { mac.step == .failed(why) }
      #expect(mac.hasNoKeys && mac.identities.load() == nil)
      #expect(mac.desks.last?.isClosed == true)
    }
    // Only the host says yes.
    var desk = try await mac.handed()
    desk.open()
    await desk.confirm()
    try await ends(.wrongKey)
    // It says so without a window.
    desk = try await mac.handed()
    await desk.confirm()
    try await ends(.wrongKey)
    desk = try await mac.handed()
    desk.open(digits: "000000")
    try await ends(.wrongKey)
    // The owner sees other digits there.
    desk = try await mac.handed()
    desk.open()
    try await eventually("digits") { if case .match? = mac.step { true } else { false } }
    mac.client.offering?.answer(match: false)
    try await ends(.differed)
    let answer = try JSONDecoder().decode(
      PairingAnswer.self, from: Data(try #require(desk.answers.first).body.utf8))
    #expect(!answer.match)
    // It does not know the secret of the offer.
    await host.turn { $0.falseProof = .forged }
    desk = try await mac.handed()
    desk.open()
    try await eventually("digits") { if case .match? = mac.step { true } else { false } }
    mac.client.offering?.answer(match: true)
    await desk.confirm()
    try await ends(.wrongKey)
    desk = try await mac.handed()
    desk.refuse()
    try await ends(.hostRefused)
    desk = try await mac.handed()
    desk.open()
    desk.leave()
    try await ends(.hostSilent)
    // Nobody answers at all.
    desk = try await mac.handed()
    try await eventually("its time runs") { mac.clock.isHolding }
    mac.clock.letGo()
    try await ends(.hostSilent)
    // It is not signed as it should be, so it gets nothing.
    mac.desks.refusal.withLock { $0 = .hostForged }
    mac.client.offering?.pairHere()
    try await ends(.hostForged)
    // The owner leaves, and the host hears it.
    mac.desks.refusal.withLock { $0 = nil }
    desk = try await mac.handed()
    desk.open()
    await mac.client.endOffer()
    #expect(desk.isClosed && mac.hasNoKeys && mac.identities.load() == nil)
  }

  @Test func withoutXinuHostNothingIsHandedOver() async throws {
    let mac = NewMac(host)
    await mac.client.start()
    _ = mac.begin()
    _ = try await mac.shownCode()
    #expect(mac.client.offering?.canPairHere == false)
    mac.client.offering?.pairHere()
    #expect(mac.isShown && mac.desks.last == nil)
    await mac.client.endOffer()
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
