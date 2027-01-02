import CryptoKit
import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

final class Counter: Sendable {
  private let count = Mutex(0)
  func next() -> Int {
    count.withLock {
      $0 += 1
      return $0
    }
  }
}

/// A question that stays open until its task is cancelled, and notes that it closed.
final class OpenQuestion: Sendable {
  let isClosed = Mutex(false)
  func ask(_ clock: TestClock) async throws -> Bool {
    do { try await clock.sleep(seconds: 100_000) } catch {
      isClosed.withLock { $0 = true }
      throw error
    }
    return true
  }
}

/// What a daemon gives for one pairing: 16 bytes.
private let oneTime = base64url(Data(repeating: 7, count: 16))

struct PairingCase {
  let host: TestHost
  let phone = TestDevice("0")

  init(
    wantsEnclave: Bool = true, place: @escaping @Sendable () throws -> LinkPlace? = { nil },
    signer: (any HostSigning)? = nil, qr: String = #"{"host":"mac.example.net"}"#,
    code: String = oneTime
  ) throws {
    host = try TestHost(wantsEnclave: wantsEnclave, place: place, signer: signer)
    let (clock, count) = (host.clock, Counter())
    host.daemon.on(.daemonPairingBegin) { _ in
      // Each attempt has a name of its own; the code is the same here, so that only the name tells them apart.
      try jsonValue(
        PairingBegun(
          pairingId: "attempt-\(count.next())", code: code, qr: qr,
          expiresAt: clock.millis() + 120_000))
    }
    try host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .active))
    try epoch(3)
  }

  func epoch(_ epoch: Int) throws {
    try host.daemon.on(
      .daemonStatus, DaemonStatus(serving: true, port: 1, paused: false, epoch: epoch, counts: [:]))
  }

  func body(_ change: (inout JSONObject) -> Void = { _ in }) throws -> SignedPairing {
    var body: JSONObject = [
      "v": .integer(1), "kind": .string("pairing"), "code": .string(oneTime),
      "daemonKeyHash": .string(daemonKeyHash(of: try host.ownPub)), "name": .string("Phone"),
      "deviceKind": .string("phone"), "signPub": .string(phone.signPub),
      "approvePub": .string(phone.approvePub), "approveKeyKind": .string("enclave"),
    ]
    change(&body)
    let text = try canonicalJson(.object(body))
    return SignedPairing(body: text, signature: try signature(text, phone.sign))
  }

  func confirm(_ request: SignedPairing? = nil, daemonPub: String? = nil) async throws -> Bool {
    let begun = try await host.service.pairing.open(host.daemon)
    let purpose = PairPurpose(
      pairingId: begun.pairingId, request: try request ?? body(), deviceId: phone.id,
      daemonPub: try daemonPub ?? host.ownPub)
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
      c.host.prompts.asked.withLock { $0 } == [
        .pair(name: "Phone", kind: "phone", digits: digits, canApprove: true)
      ])
  }

  /// Where this Mac is found goes into the code. While that is not known there is none, and the attempt before stays.
  @Test func theCodeSaysHowThisMacIsFound() async throws {
    let place = LinkPlace(
      id: String(repeating: "0a", count: 32),
      relays: [LinkRelay(kind: .free, url: "https://relay.example.net")])
    let known = Mutex(true)
    let c = try PairingCase(place: {
      guard known.withLock({ $0 }) else { throw HelperFailure(.toolFailed, "not yet") }
      return place
    })
    _ = try await c.host.service.pairing.open(c.host.daemon)
    #expect(
      c.host.daemon.params(.daemonPairingBegin) == [["link": try jsonValue(place)]])
    known.withLock { $0 = false }
    #expect(await lateCode { try await c.host.service.pairing.open(c.host.daemon) } == .toolFailed)
    #expect(c.host.daemon.params(.daemonPairingBegin).count == 1)
  }

  /// The keys in the code are the ones that the phone trusts. A daemon that was taken over names others, and more.
  @Test func theDaemonHasNoSayInTheCode() async throws {
    let place = LinkPlace(
      id: String(repeating: "0a", count: 32),
      relays: [LinkRelay(kind: .free, url: "https://relay.example.net")])
    let signer = SoftwareHostSigner()
    let forged =
      #"{"code":"other","daemonKeyHash":"other","host":"evil.example.net","hostSign":"other","more":1}"#
    let c = try PairingCase(place: { place }, signer: signer, qr: forged)
    let begun = try await c.host.service.pairing.open(c.host.daemon)
    let key = base64url(try signer.publicKey().compressedRepresentation)
    #expect(key.count == 44)
    let own: JSONObject = [
      "v": .integer(1), "link": try jsonValue(place), "code": .string(oneTime),
      "daemonKeyHash": .string(try daemonKeyHash(of: c.host.ownPub)),
      "hostSign": .string(key),
    ]
    #expect(begun.qr == (try canonicalJson(.object(own))))
    #expect(await c.host.service.pairing.look() == .code(begun))
    // Without the link only the daemon knows the name of this Mac.
    let named = try PairingCase(signer: signer, qr: forged)
    var withName = own
    withName["link"] = nil
    withName["host"] = .string("evil.example.net")
    withName["daemonKeyHash"] = .string(try daemonKeyHash(of: named.host.ownPub))
    #expect(
      try await named.host.service.pairing.open(named.host.daemon).qr
        == (try canonicalJson(.object(withName))))
  }

  /// A Mac that has no Enclave still pairs, and says so by its silence. Any other fault shows no code.
  @Test func withoutAnEnclaveTheCodeNamesNoKey() async throws {
    struct Broken: HostSigning {
      let code: ErrorCode
      func publicKey() throws -> P256.Signing.PublicKey { throw HelperFailure(code, "none") }
      func sign(_ text: String) throws -> String { throw HelperFailure(code, "none") }
    }
    let c = try PairingCase(signer: Broken(code: .vaultUnavailable))
    #expect(try await !c.host.service.pairing.open(c.host.daemon).qr.contains("hostSign"))
    let broken = try PairingCase(signer: Broken(code: .toolFailed))
    #expect(
      await lateCode { try await broken.host.service.pairing.open(broken.host.daemon) }
        == .toolFailed)
    #expect(broken.host.daemon.params(.daemonPairingCancel).count == 1)
    #expect(await broken.host.service.pairing.look() == .ended("The code could not be made."))
  }

  @Test(.enabled(if: SecureEnclave.isAvailable, "no Secure Enclave; runs on GitHub's Mac"))
  func theSigningKeyStays() throws {
    let vault = MemoryVault()
    let key = try EnclaveHostSigner(vault: vault).publicKey()
    let again = EnclaveHostSigner(vault: vault)
    let signed = try again.sign("a text")
    #expect(try again.publicKey().rawRepresentation == key.rawRepresentation)
    #expect(verifySignature("a text", signed, base64url(key.x963Representation)))
    #expect(!verifySignature("another", signed, base64url(key.x963Representation)))
    #expect(try Secrets(vault: vault).list().isEmpty, "it is no secret that anybody can ask for")
    #expect(code { try Secrets(vault: vault).get("host.sign") } == .policyBlocked)
    try again.replaceUnreadable()
    #expect(try again.publicKey().rawRepresentation == key.rawRepresentation, "it can be read")
    try vault.write("host.sign", Data("broken".utf8))
    let broken = EnclaveHostSigner(vault: vault)
    #expect(throws: HelperFailure.signingKeyUnreadable) { try broken.publicKey() }
    try broken.replaceUnreadable()
    let new = try broken.publicKey().rawRepresentation
    #expect(new != key.rawRepresentation)
    #expect(try EnclaveHostSigner(vault: vault).publicKey().rawRepresentation == new)
  }

  /// The owner gets out of it at the window. Nothing else makes a new key, and a locked Mac makes none.
  @Test func aSigningKeyThatCannotBeReadIsReplacedOnlyByTheOwner() async throws {
    final class Broken: HostSigning {
      let new = Mutex<SoftwareHostSigner?>(nil)
      func publicKey() throws -> P256.Signing.PublicKey {
        guard let key = new.withLock({ $0 }) else { throw HelperFailure.signingKeyUnreadable }
        return try key.publicKey()
      }
      func sign(_ text: String) throws -> String { throw HelperFailure.signingKeyUnreadable }
      func replaceUnreadable() throws { new.withLock { $0 = SoftwareHostSigner() } }
    }
    let signer = Broken()
    let c = try PairingCase(signer: signer)
    let desk = c.host.service.pairing
    for _ in 0..<2 {
      await #expect(throws: HelperFailure.signingKeyUnreadable) {
        try await desk.open(c.host.daemon)
      }
    }
    c.host.mac.lock()
    #expect(await lateCode { try await desk.replaceSigningKey() } == .hostLocked)
    #expect(signer.new.withLock { $0 == nil })
    c.host.mac.lock(false)
    try await desk.replaceSigningKey()
    #expect(try await desk.open(c.host.daemon).qr.contains("hostSign"))
  }

  /// Without a way to this Mac, or without its 16 bytes, the text is no code for any phone, so none is shown.
  @Test(arguments: [
    (#"{"v":1}"#, oneTime), (#"{"host":null}"#, oneTime), ("no text", oneTime),
    (#"{"host":"mac.example.net"}"#, "one-time"), (#"{"host":"mac.example.net"}"#, ""),
  ]) func aCodeThatNoPhoneTakesIsNotShown(qr: String, given: String) async throws {
    let c = try PairingCase(qr: qr, code: given)
    let desk = c.host.service.pairing
    #expect(await lateCode { try await desk.open(c.host.daemon) } == .toolFailed)
    #expect(await desk.look() == .ended("The code could not be made."))
    #expect(c.host.daemon.params(.daemonPairingCancel) == [["pairingId": .string("attempt-1")]])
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
      // Its patience, the silent side, and the look each second whether the Mac was locked.
      await until { clock.sleepers == 3 }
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

  private func scanned(_ c: PairingCase) async throws -> PairPurpose {
    let begun = try await c.host.service.pairing.open(c.host.daemon)
    return PairPurpose(
      pairingId: begun.pairingId, request: try c.body(), deviceId: c.phone.id,
      daemonPub: try c.host.ownPub)
  }

  @Test func theWindowFollowsThePairingToItsEnd() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    let clock = c.host.clock
    #expect(await desk.look() == .none)
    let purpose = try await scanned(c)
    guard case .code = await desk.look() else {
      Issue.record("no code")
      return
    }
    c.host.prompts.says {
      try await clock.sleep(seconds: 60)
      return true
    }
    async let answer = desk.confirm(purpose, c.host.daemon)
    await until { clock.waits(60) }
    // Claimed: the picture must not invite another scan.
    #expect(await desk.look() == .compare)
    clock.advance(60)
    #expect(try await answer)
    #expect(await desk.look() == .done(name: "Phone"))
    // Nobody cancels what is done.
    await desk.close()
    #expect(c.host.daemon.params(.daemonPairingCancel).isEmpty)
    #expect(await desk.look() == .none)
  }

  @Test func theCodeLeavesTheWindowWithItsTimeOrTheLock() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    _ = try await scanned(c)
    c.host.clock.advance(120)
    #expect(await desk.look() == .ended("The code is no longer good."))
    let purpose = try await scanned(c)
    c.host.mac.lock()
    #expect(await desk.look() == .ended("The Mac was locked."))
    c.host.mac.lock(false)
    #expect(await lateCode { try await desk.confirm(purpose, c.host.daemon) } == .approvalMismatch)
    // Each cancel names what it ends.
    let cancels = c.host.daemon.params(.daemonPairingCancel)
    #expect(cancels == [["pairingId": .string("attempt-1")], ["pairingId": .string("attempt-2")]])
  }

  @Test func aRefusalAndALostDaemonEndIt() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    c.host.prompts.says { false }
    #expect(try await c.confirm() == false)
    #expect(await desk.look() == .ended("The device was not paired."))
    _ = try await scanned(c)
    await desk.lost(FakeDaemon())
    #expect(await desk.look().isOpen)
    await desk.lost(c.host.daemon)
    #expect(await desk.look() == .ended("Xinu Bot ended meanwhile."))
  }

  @Test func theLockTakesTheDigitsFromTheScreen() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    let (clock, mac) = (c.host.clock, c.host.mac)
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let purpose = try await scanned(c)
    async let answer = lateCode { try await desk.confirm(purpose, c.host.daemon) }
    await until { clock.sleepers == 3 }
    mac.lock()
    clock.advance(1)
    #expect(await answer == .hostLocked)
    #expect(question.isClosed.withLock { $0 })
    #expect(await desk.look() == .ended("The Mac was locked."))
    #expect(c.isEmpty)
  }

  /// The owner said yes at the Mac, and the phone has not answered yet.
  @Test func theLockEndsAPairingThatWaitsForThePhone() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    let (clock, mac) = (c.host.clock, c.host.mac)
    c.host.daemon.on(.daemonPairingConfirm) { _ in
      try await clock.sleep(seconds: 60)
      return try jsonValue(PairingConfirmed(state: .active))
    }
    for locksInTheLastSecond in [false, true] {
      let purpose = try await scanned(c)
      async let answer = lateCode { try await desk.confirm(purpose, c.host.daemon) }
      await until { clock.waits(60) }
      if locksInTheLastSecond {
        // The yes of the phone and the look at the lock come at the same moment.
        mac.lock()
        clock.advance(60)
      } else {
        await until { clock.waits(1) }
        mac.lock()
        clock.advance(1)
      }
      #expect(await answer == .hostLocked)
      #expect(c.isEmpty && c.host.state.now.epoch == nil)
      #expect(await desk.look() == .ended("The Mac was locked."))
      mac.lock(false)
    }
  }

  @Test func aNewCodeClosesTheQuestionOfTheOneBefore() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    let clock = c.host.clock
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let first = try await scanned(c)
    async let answer = lateCode { try await desk.confirm(first, c.host.daemon) }
    await until { clock.sleepers == 3 }
    // The window alone was closed: the device has claimed the code and goes on.
    await desk.close()
    #expect(!question.isClosed.withLock { $0 })
    #expect(c.host.daemon.params(.daemonPairingCancel).isEmpty)
    let second = try await scanned(c)
    #expect(await answer == .conflict)
    #expect(question.isClosed.withLock { $0 })
    #expect(c.isEmpty)
    #expect(c.host.daemon.params(.daemonPairingCancel) == [["pairingId": .string("attempt-1")]])
    // What still comes for the first one opens no window, although its code would fit.
    c.host.prompts.says { true }
    let late = await lateCode { try await desk.confirm(first, c.host.daemon) }
    #expect(late == .approvalMismatch)
    guard case .code = await desk.look() else {
      Issue.record("the second code is gone")
      return
    }
    #expect(try await desk.confirm(second, c.host.daemon))
    #expect(
      c.host.daemon.params(.daemonPairingConfirm).map { $0["pairingId"] } == [.string("attempt-2")])
    #expect(await desk.look() == .done(name: "Phone"))
  }

  /// The phone said no, before or after the yes at the Mac.
  @Test func theDaemonsCancelClosesTheQuestion() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    let clock = c.host.clock
    let question = OpenQuestion()
    for hasSaidYes in [false, true] {
      c.host.prompts.says { hasSaidYes ? true : try await question.ask(clock) }
      if hasSaidYes {
        c.host.daemon.on(.daemonPairingConfirm) { _ in
          try await clock.sleep(seconds: 100_000)
          return .null
        }
      }
      let purpose = try await scanned(c)
      async let answer = lateCode { try await desk.confirm(purpose, c.host.daemon) }
      await until { clock.waits(100_000) }
      await desk.cancelled("another")
      #expect(await desk.look() == .compare)
      await desk.cancelled(purpose.pairingId)
      #expect(await answer == .conflict)
      #expect(await desk.look() == .ended("The device was not paired."))
      #expect(c.isEmpty)
    }
    #expect(question.isClosed.withLock { $0 })
    // It ended there, so it is not told back.
    #expect(c.host.daemon.params(.daemonPairingCancel).isEmpty)
    // One that is done stays.
    try c.host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .active))
    let last = try await scanned(c)
    #expect(try await desk.confirm(last, c.host.daemon))
    await desk.cancelled(last.pairingId)
    #expect(await desk.look() == .done(name: "Phone"))
    #expect(!c.isEmpty)
  }

  @Test func theEndOfTheDaemonClosesTheQuestion() async throws {
    let c = try PairingCase()
    let desk = c.host.service.pairing
    let clock = c.host.clock
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let purpose = try await scanned(c)
    async let answer = lateCode { try await desk.confirm(purpose, c.host.daemon) }
    await until { clock.sleepers == 3 }
    await desk.lost(c.host.daemon)
    #expect(await answer == .conflict)
    #expect(question.isClosed.withLock { $0 })
    #expect(await desk.look() == .ended("Xinu Bot ended meanwhile."))
    #expect(c.isEmpty)
  }

  @Test func aCodeThatComesAfterTheLockIsTakenBack() async throws {
    let c = try PairingCase()
    let mac = c.host.mac
    let begun = try jsonValue(
      PairingBegun(
        pairingId: "late", code: oneTime, qr: "qr", expiresAt: c.host.clock.millis() + 120_000))
    c.host.daemon.on(.daemonPairingBegin) { _ in
      mac.lock()
      return begun
    }
    #expect(await lateCode { try await c.host.service.pairing.open(c.host.daemon) } == .hostLocked)
    #expect(await c.host.service.pairing.look() == .ended("The Mac was locked."))
    #expect(c.host.daemon.params(.daemonPairingCancel) == [["pairingId": .string("late")]])
  }

  @Test func aPhoneWithoutAnApprovalKeyIsAskedAboutAsOne() async throws {
    let c = try PairingCase()
    let request = try c.body {
      $0["approvePub"] = nil
      $0["approveKeyKind"] = nil
    }
    #expect(try await c.confirm(request))
    guard case .pair(_, "phone", _, let canApprove)? = c.host.prompts.asked.withLock({ $0.last })
    else {
      Issue.record("not asked")
      return
    }
    #expect(!canApprove)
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
    let purpose = try await scanned(c)
    c.host.clock.advance(120)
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

/// What the app heard while its window was open.
private final class Heard: Sendable {
  private let all = Mutex<[PairingOpened]>([])
  var digits: [String] { all.withLock { $0.map(\.sixDigits) } }
  func hear(_ opened: PairingOpened) { all.withLock { $0.append(opened) } }
}

private struct OfferCase {
  let host: TestHost
  let app = TestDevice("5")
  let secret = Data((0..<32).map { UInt8($0) })
  static let place = LinkPlace(
    id: String(repeating: "0a", count: 32),
    relays: [LinkRelay(kind: .free, url: "https://relay.example.net")])
  let heard = Heard()

  init(place: LinkPlace? = Self.place) throws {
    host = try TestHost(place: { place })
    let (id, own, clock, count) = (app.id, try host.ownPub, host.clock, Counter())
    let digits = sixDigits(daemonPub: own, signPub: app.signPub)!
    host.daemon.on(.daemonPairingOffer) { _ in
      try jsonValue(
        PairingOpened(
          pairingId: "offer-\(count.next())", deviceId: id, daemonPub: own, sixDigits: digits,
          expiresAt: clock.millis() + 120_000))
    }
    try host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .active))
    try host.daemon.on(
      .daemonStatus, DaemonStatus(serving: true, port: 1, paused: false, epoch: 3, counts: [:]))
  }

  func offer(of app: TestDevice? = nil, _ change: (inout PairingOffer) -> Void = { _ in }) throws
    -> PairingOffer
  {
    let app = app ?? self.app
    let now = host.clock.millis()
    var offer = PairingOffer(
      offerId: UUID().uuidString, name: "This Mac", kind: .mac, signPub: app.signPub,
      hostInstalled: true, issuedAt: now, expiresAt: now + 120_000, proof: "")
    change(&offer)
    offer.proof = try signature(offerProofText(offer), app.sign)
    return offer
  }

  func take(_ offer: PairingOffer) async -> OfferAnswer {
    await host.service.offers.take(offer, secret: secret, daemon: host.daemon) {
      heard.hear($0)
    }
  }
  func status(_ offer: PairingOffer) throws -> PairStatus {
    let own = try host.ownPub
    return PairStatus(
      deviceId: app.id, epoch: 3, daemonPub: own,
      hostTag: try hostTag(secret, daemonKeyHash(of: own), offer.offerId), link: Self.place)
  }
  var questions: Int { host.prompts.asked.withLock { $0.count } }
  /// What the daemon was told: true with the tag.
  var answers: [Bool] { host.daemon.params(.daemonPairingConfirm).map { $0["hostTag"] != nil } }
}

@Suite("pairing-offer") struct PairingOfferTests {
  @Test func aConfirmedOfferGivesTheTagAndNoApprovalKey() async throws {
    let c = try OfferCase()
    let offer = try c.offer()
    #expect(await c.take(offer) == .confirmed(try c.status(offer)))
    let digits = sixDigits(daemonPub: try c.host.ownPub, signPub: c.app.signPub)!
    #expect(c.heard.digits == [digits])
    #expect(c.host.state.now.devices[c.app.id]?.kind == "mac")
    #expect(c.host.state.now.keys.isEmpty)
    #expect(c.host.state.now.epoch == 3)
    #expect(c.answers == [true])
    // Used before.
    #expect(await c.take(offer) == .refused)
    #expect(c.questions == 1)
  }

  @Test func aPairedMacMayOfferAgainAndARevokedOneMayNot() async throws {
    let c = try OfferCase()
    for name in ["This Mac", "The Same Mac"] {
      #expect(await c.take(try c.offer { $0.name = name }) != .refused)
      #expect(c.host.state.now.devices[c.app.id]?.name == name)
    }
    // The daemon names its id for another key.
    #expect(await c.take(try c.offer(of: TestDevice("6"))) == .refused)
    try c.host.service.enrolment.deviceRevoked(c.app.id, keyIds: [])
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.questions == 2)
  }

  @Test func aWrongOfferOpensNoWindow() async throws {
    let c = try OfferCase()
    let now = c.host.clock.millis()
    var forged = try c.offer()
    forged.name = "Another"
    let offers = [
      forged,
      try c.offer { $0.approvePub = c.app.approvePub },
      try c.offer { $0.kind = .phone },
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
        pairingId: "offer", deviceId: c.app.id, daemonPub: c.app.approvePub, sixDigits: digits,
        expiresAt: c.host.clock.millis() + 1000))
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.questions == 0 && c.heard.digits.isEmpty)
    #expect(c.answers == [false])
  }

  /// The app could never call a host that has no place on the link.
  @Test func aHostWithoutAPlaceOpensNoWindow() async throws {
    let c = try OfferCase(place: nil)
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.questions == 0 && c.host.daemon.params(.daemonPairingOffer).isEmpty)
  }

  /// What the owner said in the app goes to the daemon as it was signed, and only while a window is open.
  @Test func theAnswerOfTheAppGoesOn() async throws {
    let c = try OfferCase()
    let clock = c.host.clock
    try c.host.daemon.on(.daemonPairingAnswer, Done(ok: true))
    let answer = SignedPairing(body: "{}", signature: "s")
    await c.host.service.offers.answered(answer)
    #expect(c.host.daemon.params(.daemonPairingAnswer).isEmpty)
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let offer = try c.offer()
    let waiting = Task { await c.take(offer) }
    await until { clock.waits(100_000) }
    await c.host.service.offers.answered(answer)
    #expect(
      c.host.daemon.params(.daemonPairingAnswer) == [["answer": try jsonValue(answer)]])
    waiting.cancel()
    #expect(await waiting.value == .refused)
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
    await until { clock.sleepers == 3 }
    // One window at a time.
    #expect(await c.take(try c.offer(of: TestDevice("6"))) == .refused)
    clock.advance(120)
    #expect(await answer == .refused)
    #expect(c.answers == [false, false, false, false])
    #expect(c.host.state.now.devices.isEmpty)
  }

  @Test func aNewerOfferOfTheSameAppTakesThePlaceOfTheOlder() async throws {
    let c = try OfferCase()
    let clock = c.host.clock
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let (old, new) = (try c.offer(), try c.offer())
    async let answer = c.take(old)
    await until { clock.sleepers == 3 }
    c.host.prompts.says { true }
    #expect(await c.take(new) == .confirmed(try c.status(new)))
    #expect(await answer == .refused)
    #expect(question.isClosed.withLock { $0 })
    // Both have the same device id, so only the name of the attempt says which one was declined.
    let told = c.host.daemon.params(.daemonPairingConfirm)
    #expect(told.map { $0["pairingId"] } == [.string("offer-1"), .string("offer-2")])
    #expect(c.answers == [false, true])
  }

  @Test func anOfferThatEndsAfterTheYesIsCancelled() async throws {
    let c = try OfferCase()
    let clock = c.host.clock
    c.host.daemon.on(.daemonPairingConfirm) { _ in
      try await clock.sleep(seconds: 100_000)
      return .null
    }
    let offer = try c.offer()
    async let answer = c.take(offer)
    await until { clock.waits(100_000) }
    await c.host.service.offers.lost(c.host.daemon)
    #expect(await answer == .refused)
    // A second answer would be the first one's to the daemon, and the new device's yes would let it in.
    #expect(c.answers == [true])
    #expect(c.host.daemon.params(.daemonPairingCancel) == [["pairingId": .string("offer-1")]])
    #expect(c.host.state.now.devices.isEmpty)
  }

  @Test func theLockEndsAnOfferThatWaitsForItsApp() async throws {
    let c = try OfferCase()
    let (clock, mac) = (c.host.clock, c.host.mac)
    c.host.daemon.on(.daemonPairingConfirm) { _ in
      try await clock.sleep(seconds: 100_000)
      return .null
    }
    let offer = try c.offer()
    async let answer = c.take(offer)
    await until { clock.waits(100_000) && clock.waits(1) }
    mac.lock()
    clock.advance(1)
    #expect(await answer == .refused)
    #expect(c.answers == [true])
    #expect(c.host.daemon.params(.daemonPairingCancel) == [["pairingId": .string("offer-1")]])
    #expect(c.host.state.now.devices.isEmpty && c.host.state.now.epoch == nil)
  }

  /// The chat app went away, which cancels the task that waits for the answer.
  @Test func whoeverStopsWaitingTakesTheOfferBack() async throws {
    let c = try OfferCase()
    let clock = c.host.clock
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let first = try c.offer()
    let waiting = Task { await c.take(first) }
    await until { clock.waits(100_000) }
    waiting.cancel()
    #expect(await waiting.value == .refused)
    #expect(question.isClosed.withLock { $0 })
    #expect(c.answers == [false])
    // After the yes as well.
    c.host.prompts.says { true }
    c.host.daemon.on(.daemonPairingConfirm) { _ in
      try await clock.sleep(seconds: 90_000)
      return .null
    }
    let second = try c.offer()
    let later = Task { await c.take(second) }
    await until { clock.waits(90_000) }
    later.cancel()
    #expect(await later.value == .refused)
    #expect(c.host.daemon.params(.daemonPairingCancel) == [["pairingId": .string("offer-2")]])
    #expect(c.host.state.now.devices.isEmpty)
  }

  @Test func theDaemonsCancelClosesTheOffer() async throws {
    let c = try OfferCase()
    let clock = c.host.clock
    let question = OpenQuestion()
    c.host.prompts.says { try await question.ask(clock) }
    let offer = try c.offer()
    async let answer = c.take(offer)
    await until { clock.waits(100_000) }
    await c.host.service.offers.cancelled("another")
    #expect(!question.isClosed.withLock { $0 })
    await c.host.service.offers.cancelled("offer-1")
    #expect(await answer == .refused)
    #expect(question.isClosed.withLock { $0 })
    #expect(c.host.state.now.devices.isEmpty)
  }

  /// The no of the new device can overtake the answer that names the attempt.
  @Test func aCancelBeforeTheOfferHasItsNameOpensNoWindow() async throws {
    let c = try OfferCase()
    let (offers, id, own) = (c.host.service.offers, c.app.id, try c.host.ownPub)
    let (clock, digits) = (
      c.host.clock, sixDigits(daemonPub: own, signPub: c.app.signPub)!
    )
    c.host.daemon.on(.daemonPairingOffer) { _ in
      await offers.cancelled("another")
      await offers.cancelled("offer-1")
      return try jsonValue(
        PairingOpened(
          pairingId: "offer-1", deviceId: id, daemonPub: own, sixDigits: digits,
          expiresAt: clock.millis() + 120_000))
    }
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.questions == 0)
    #expect(c.host.state.now.devices.isEmpty)
  }

  /// Once the daemon has written the device, both hold it, whatever happens to the one who waits.
  @Test func whatTheDaemonHasWrittenIsWrittenHere() async throws {
    let c = try OfferCase()
    let mac = c.host.mac
    let active = try jsonValue(PairingConfirmed(state: .active))
    // The lock is seen before or after the answer. A daemon that lives always answers a cancel; only one that is gone
    // does not, and then nobody waits for its last word either.
    try c.host.daemon.on(.daemonPairingCancel, Done(ok: true))
    c.host.daemon.on(.daemonPairingConfirm) { _ in
      mac.lock()
      return active
    }
    guard case .confirmed = await c.take(try c.offer()) else {
      Issue.record("the daemon has a device that this Mac does not know")
      return
    }
    #expect(c.host.state.now.devices[c.app.id] != nil)
  }

  /// The Mac locks while the answer is under way, so the daemon hears the end of an attempt that it has written.
  @Test func anAnswerThatCrossesTheCancelStillCounts() async throws {
    let c = try OfferCase()
    let (mac, clock) = (c.host.mac, c.host.clock)
    let active = try jsonValue(PairingConfirmed(state: .active))
    try c.host.daemon.on(.daemonPairingCancel, Done(ok: true))
    c.host.daemon.on(.daemonPairingConfirm) { [daemon = c.host.daemon] _ in
      // The yes is here, so from now on only the lock can end it. It is looked at once a second.
      mac.lock()
      for _ in 0..<10_000 where daemon.params(.daemonPairingCancel).isEmpty {
        if clock.waits(1) { clock.advance(1) }
        try await Task.sleep(for: .milliseconds(1))
      }
      return active
    }
    guard case .confirmed = await c.take(try c.offer()) else {
      Issue.record("the daemon has a device that this Mac does not know")
      return
    }
    #expect(c.host.daemon.params(.daemonPairingCancel).count == 1)
    #expect(c.host.state.now.devices[c.app.id] != nil)
  }

  @Test func theNewDevicesNoIsARefusal() async throws {
    let c = try OfferCase()
    try c.host.daemon.on(.daemonPairingConfirm, PairingConfirmed(state: .declined))
    #expect(await c.take(try c.offer()) == .refused)
    #expect(c.host.state.now.devices.isEmpty)
  }
}
