import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

struct PairingCase {
  let host: TestHost
  let phone = TestDevice("0")

  init(wantsEnclave: Bool = true) throws {
    host = try TestHost(wantsEnclave: wantsEnclave)
    try host.daemon.on(
      .daemonPairingBegin,
      PairingBegun(code: "one-time", qr: "qr", expiresAt: host.clock.millis() + 120_000))
    try host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .active))
    try epoch(3)
  }

  func epoch(_ epoch: Int) throws {
    try host.daemon.on(
      .daemonStatus, DaemonStatus(serving: true, port: 1, paused: false, epoch: epoch, counts: [:]))
  }

  func body(_ change: (inout JSONObject) -> Void = { _ in }) throws -> SignedPairing {
    var body: JSONObject = [
      "v": .integer(1), "kind": .string("pairing"), "code": .string("one-time"),
      "daemonKeyHash": .string(daemonKeyHash(of: try host.ownPub)), "name": .string("Phone"),
      "deviceKind": .string("phone"), "signPub": .string(phone.signPub),
      "approvePub": .string(phone.approvePub), "approveKeyKind": .string("enclave"),
    ]
    change(&body)
    let text = try canonicalJson(.object(body))
    return SignedPairing(body: text, signature: try signature(text, phone.sign))
  }

  func confirm(_ request: SignedPairing? = nil, daemonPub: String? = nil) async throws -> Bool {
    _ = try await host.service.pairing.open(host.daemon)
    let purpose = PairPurpose(
      request: try request ?? body(), deviceId: phone.id, daemonPub: try daemonPub ?? host.ownPub)
    return try await host.service.pairing.confirm(purpose, host.daemon)
  }

  var isEmpty: Bool { host.state.now.devices.isEmpty && host.state.now.keys.isEmpty }
}

@Suite("pairing-confirm") struct PairingConfirmTests {
  @Test func bothAnswersMakeTheKeyActive() async throws {
    let c = try PairingCase()
    let state = c.host.state
    let id = c.phone.approveId
    let active = try jsonValue(PairingConfirmed(state: .active))
    c.host.daemon.on(.daemonPairingConfirm) { params in
      // At this point only the host has said yes.
      #expect(state.now.keys[id]?.state == .pending)
      #expect(code { try AuthorityVerifier.key(id, state.now) } == .badSignature)
      #expect(params.fields["keyId"] == .string(id))
      return active
    }
    #expect(try await c.confirm())
    #expect(state.now.keys[id]?.state == .active)
    #expect(state.now.epoch == 3)
    let digits = sixDigits(daemonPub: try c.host.ownPub, signPub: c.phone.signPub)!
    #expect(
      c.host.prompts.asked.withLock { $0 } == [.pair(name: "Phone", kind: "phone", digits: digits)])
  }

  @Test func aNoOnEitherSideLeavesNothing() async throws {
    let c = try PairingCase()
    c.host.prompts.says { false }
    #expect(try await c.confirm() == false)
    #expect(c.isEmpty)
    #expect(c.host.daemon.params(.daemonPairingConfirm).isEmpty)
    c.host.prompts.says { true }
    try c.host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .declined))
    #expect(try await c.confirm() == false)
    #expect(c.isEmpty)
    #expect(c.host.state.now.epoch == nil)
  }

  @Test func silenceOnEitherSideLeavesNothing() async throws {
    for atHost in [true, false] {
      let c = try PairingCase()
      let clock = c.host.clock
      let forever: @Sendable () async throws -> Void = { try await clock.sleep(seconds: 100_000) }
      if atHost {
        c.host.prompts.says {
          try await forever()
          return true
        }
      } else {
        c.host.daemon.on(.daemonPairingConfirm) { _ in
          try await forever()
          return .null
        }
      }
      async let answer = lateCode { try await c.confirm() }
      await until { clock.sleepers == 2 }
      clock.advance(120)
      #expect(await answer == .timeout)
      #expect(c.isEmpty)
    }
  }

  @Test func aLockedMacLeavesNothing() async throws {
    let c = try PairingCase()
    let mac = c.host.mac
    c.host.prompts.says {
      mac.lock()
      return true
    }
    #expect(await lateCode { try await c.confirm() } == .hostLocked)
    #expect(await lateCode { try await c.host.service.pairing.open(c.host.daemon) } == .hostLocked)
    #expect(c.isEmpty)
  }

  @Test func aBodyThatIsNotRightShowsNoWindow() async throws {
    let c = try PairingCase()
    var forged = try c.body()
    forged.body = forged.body.replacing("Phone", with: "Phony")
    let other = TestDevice("1")
    let cases: [(ErrorCode, SignedPairing, String?)] = [
      (.badSignature, forged, nil),
      (.approvalMismatch, try c.body(), other.signPub),
      (.approvalMismatch, try c.body { $0["daemonKeyHash"] = .string("0") }, nil),
      (.approvalMismatch, try c.body { $0["code"] = .string("guess") }, nil),
      (.policyBlocked, try c.body { $0["deviceKind"] = .string("mac") }, nil),
      (.policyBlocked, try c.body { $0["deviceKind"] = .string("cli") }, nil),
      (.policyBlocked, try c.body { $0["deviceKind"] = .string("node") }, nil),
      (.policyBlocked, try c.body { $0["approveKeyKind"] = .string("software") }, nil),
      (.badSignature, try c.body { $0["approvePub"] = $0["signPub"] }, nil),
      (.badSignature, try c.body { $0["more"] = .bool(true) }, nil),
    ]
    for (expected, request, key) in cases {
      #expect(await lateCode { try await c.confirm(request, daemonPub: key) } == expected)
    }
    #expect(c.isEmpty)
    #expect(c.host.prompts.asked.withLock { $0.isEmpty })
  }

  @Test func theCodeIsGoodForItsTimeOnly() async throws {
    let c = try PairingCase()
    _ = try await c.host.service.pairing.open(c.host.daemon)
    c.host.clock.advance(120)
    let purpose = PairPurpose(
      request: try c.body(), deviceId: c.phone.id, daemonPub: try c.host.ownPub)
    let desk = c.host.service.pairing
    #expect(await lateCode { try await desk.confirm(purpose, c.host.daemon) } == .approvalMismatch)
  }

  @Test func aCliBringsNoKey() async throws {
    let c = try PairingCase()
    let request = try c.body {
      $0["deviceKind"] = .string("cli")
      $0["approvePub"] = nil
      $0["approveKeyKind"] = nil
    }
    #expect(try await c.confirm(request))
    #expect(c.host.state.now.keys.isEmpty)
    #expect(c.host.state.now.devices[c.phone.id]?.kind == "cli")
  }

  @Test func aKeyOfBeforeIsNotTakenAgain() async throws {
    let c = try PairingCase()
    #expect(try await c.confirm())
    try c.host.service.enrolment.deviceRevoked(c.phone.id, keyIds: [])
    #expect(await lateCode { try await c.confirm() } == .deviceRevoked)
  }

  @Test func aPairingThatWasUnderWayEndsWithTheHelper() throws {
    let c = try PairingCase()
    try c.host.state.change { state in
      state.devices[c.phone.id] = .init(name: "a", kind: "phone", signPub: c.phone.signPub)
      state.keys[c.phone.approveId] = .init(
        deviceId: c.phone.id, pub: c.phone.approvePub, state: .pending, way: .host)
    }
    let after = try StateBox(storage: c.host.storage).now
    #expect(after.devices.isEmpty && after.keys.isEmpty)
  }

  @Test func aNameCannotPlayTricks() {
    #expect(shownName("Pho\u{202E}ne\n000000") == "Phone000000")
    #expect(shownName("\u{200B}") == "A device without a name")
    #expect(shownName(String(repeating: "a", count: 200)).count == 64)
  }
}

private struct OfferCase {
  let host: TestHost
  let app = TestDevice("5")
  let secret = Data((0..<32).map { UInt8($0) })

  init() throws {
    host = try TestHost()
    try host.daemon.on(
      .daemonPairingOffer,
      PairingOpened(
        deviceId: app.id, daemonPub: try host.ownPub,
        sixDigits: sixDigits(daemonPub: try host.ownPub, signPub: app.signPub)!,
        expiresAt: host.clock.millis() + 120_000))
    try host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .active))
  }

  func offer(_ change: (inout PairingOffer) -> Void = { _ in }) throws -> PairingOffer {
    let now = host.clock.millis()
    var offer = PairingOffer(
      offerId: UUID().uuidString, name: "This Mac", signPub: app.signPub, hostInstalled: true,
      issuedAt: now, expiresAt: now + 120_000, proof: "")
    change(&offer)
    offer.proof = try signature(offerProofText(offer), app.sign)
    return offer
  }

  func take(_ offer: PairingOffer) async -> OfferAnswer {
    await host.service.offers.take(offer, secret: secret, daemon: host.daemon)
  }
  var questions: Int { host.prompts.asked.withLock { $0.count } }
  /// What the daemon was told: true with the tag.
  var told: [Bool] { host.daemon.params(.daemonPairingConfirm).map { $0["hostTag"] != nil } }
}

@Suite("pairing-offer") struct PairingOfferTests {
  @Test func aConfirmedOfferGivesTheTagAndNoApprovalKey() async throws {
    let c = try OfferCase()
    let offer = try c.offer()
    let tag = try hostTag(c.secret, daemonKeyHash(of: c.host.ownPub), offer.offerId)
    #expect(await c.take(offer) == .confirmed(hostTag: tag))
    #expect(c.host.state.now.devices[c.app.id]?.kind == "mac")
    #expect(c.host.state.now.keys.isEmpty)
    #expect(c.told == [true])
    // Used before.
    #expect(await c.take(offer) == .refused)
    #expect(c.questions == 1)
  }

  @Test func aWrongOfferOpensNoWindow() async throws {
    let c = try OfferCase()
    let now = c.host.clock.millis()
    var forged = try c.offer()
    forged.name = "Another"
    let offers = [
      forged,
      try c.offer { $0.approvePub = c.app.approvePub },
      try c.offer {
        $0.issuedAt = now - 121_000
        $0.expiresAt = now + 1
      },
      try c.offer { $0.expiresAt = now + 120_001 },
      try c.offer { $0.issuedAt = now + 1000 },
      try c.offer { $0.expiresAt = now },
    ]
    for offer in offers { #expect(await c.take(offer) == .refused) }
    #expect(c.questions == 0)
    #expect(c.host.daemon.params(.daemonPairingOffer).isEmpty)
  }

  @Test func aDaemonWithAnotherKeyOpensNoWindow() async throws {
    let c = try OfferCase()
    let digits = sixDigits(daemonPub: c.app.approvePub, signPub: c.app.signPub)!
    try c.host.daemon.on(
      .daemonPairingOffer,
      PairingOpened(
        deviceId: c.app.id, daemonPub: c.app.approvePub, sixDigits: digits,
        expiresAt: c.host.clock.millis() + 1000))
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.questions == 0)
    #expect(c.told == [false])
  }

  @Test func everyOtherEndIsARefusal() async throws {
    let c = try OfferCase()
    let mac = c.host.mac
    c.host.prompts.says { false }
    #expect(await c.take(try c.offer()) == .refused)
    c.host.prompts.says { throw CancellationError() }
    #expect(await c.take(try c.offer()) == .refused)
    c.host.prompts.says {
      mac.lock()
      return true
    }
    #expect(await c.take(try c.offer()) == .refused)
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.questions == 3)
    mac.lock(false)
    let clock = c.host.clock
    c.host.prompts.says {
      try await clock.sleep(seconds: 100_000)
      return true
    }
    let last = try c.offer()
    async let answer = c.take(last)
    await until { clock.sleepers == 2 }
    // One window at a time.
    #expect(await c.take(try c.offer()) == .refused)
    clock.advance(120)
    #expect(await answer == .refused)
    #expect(c.told == [false, false, false, false])
    #expect(c.host.state.now.devices.isEmpty)
  }

  @Test func theNewDevicesNoIsARefusal() async throws {
    let c = try OfferCase()
    try c.host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .declined))
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.host.state.now.devices.isEmpty)
  }
}
