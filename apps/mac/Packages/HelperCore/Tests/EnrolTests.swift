import CryptoKit
import Foundation
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

private struct EnrolCase {
  let host: TestHost
  let phone = TestDevice("0")
  let mac = TestDevice("5")

  init() throws {
    host = try TestHost()
    try host.add(phone)
  }
  var enrolment: Enrolment { host.service.enrolment }
  var keys: [String: HelperState.ApprovalKey] { host.state.now.keys }

  func params(
    of device: TestDevice? = nil, signer: TestDevice? = nil,
    key: P256.Signing.PrivateKey? = nil, approve: String? = nil,
    bare: Bool = false, offerId: String = "o1", kind: PairingOffer.Kind = .mac,
    onHost: Bool = true, change: (inout OwnerDevice) -> Void = { _ in },
    spoil: (inout DeviceEnrolParams) -> Void = { _ in }
  ) throws -> DeviceEnrolParams {
    let mac = device ?? mac
    let signer = signer ?? phone
    let approvePub = bare ? nil : approve ?? mac.approvePub
    var offer = PairingOffer(
      offerId: offerId, name: "Mac", kind: kind, signPub: mac.signPub, approvePub: approvePub,
      hostInstalled: onHost, issuedAt: 1000, expiresAt: 2000, proof: "")
    offer.proof = try signature(offerProofText(offer), mac.sign)
    var body = OwnerDevice(
      expiresAt: 3000, epoch: 7, deviceId: signer.id, nonce: "n", offerId: offerId,
      offerIssuedAt: 1000, offerExpiresAt: 2000, name: "Mac",
      deviceKind: .init(rawValue: kind.rawValue)!, signPub: mac.signPub, approvePub: approvePub,
      hostInstalled: onHost)
    change(&body)
    let text = try canonicalJson(body)
    var p = DeviceEnrolParams(
      deviceId: mac.id, keyId: keyId(of: approvePub ?? mac.signPub)!,
      owner: OwnerSigned(
        body: text, keyId: signer.approveId, signature: try signature(text, key ?? signer.approve)),
      offer: offer)
    spoil(&p)
    return p
  }

  func refused(_ p: DeviceEnrolParams) -> ErrorCode? {
    let before = host.state.now
    let refusal = code { try enrolment.enrol(p) }
    #expect(refusal == nil || host.state.now == before)
    return refusal
  }
}

@Suite("device-enrol") struct DeviceEnrolTests {
  @Test func aSignedBodyStoresTheKeyAndMayBeRepeated() throws {
    let c = try EnrolCase()
    let p = try c.params()
    #expect(c.refused(p) == nil)
    #expect(c.keys[c.mac.approveId]?.state == .active)
    let after = c.host.state.now
    #expect(c.refused(p) == nil)
    #expect(c.host.state.now == after)
    // It stays stored when the key that signed it is retired, and answers the same.
    try c.enrolment.keyRetired(c.phone.approveId, activates: nil)
    #expect(c.refused(p) == nil)
  }

  @Test func whatTheOwnerDidNotSignIsRefused() throws {
    let c = try EnrolCase()
    let stranger = TestDevice("1")
    let other = "x"
    let cases: [(ErrorCode, DeviceEnrolParams)] = [
      (.badSignature, try c.params(signer: stranger)),
      (.badSignature, try c.params(key: c.phone.sign)),
      (.badSignature, try c.params(signer: c.mac)),
      (.badSignature, try c.params(spoil: { $0.offer.proof = $0.owner.signature })),
      (.staleEpoch, try c.params(change: { $0.epoch = 6 })),
      (.approvalMismatch, try c.params(change: { $0.offerId = other })),
      (.approvalMismatch, try c.params(change: { $0.name = other })),
      (.approvalMismatch, try c.params(change: { $0.deviceKind = .phone })),
      (.approvalMismatch, try c.params(change: { $0.signPub = stranger.signPub })),
      (.approvalMismatch, try c.params(change: { $0.approvePub = stranger.approvePub })),
      (.approvalMismatch, try c.params(change: { $0.hostInstalled = false })),
      // The key of the link is one of the things that the owner signed.
      (
        .approvalMismatch,
        try c.params(change: { $0.link = .init(id: String(repeating: "0a", count: 32), relays: []) }
        )
      ),
      (.approvalMismatch, try c.params(change: { $0.offerExpiresAt = 2001 })),
      (.approvalMismatch, try c.params(change: { $0.deviceId = other })),
      (.approvalMismatch, try c.params(kind: .phone)),
      // A Mac that only helps has no key that approves, and no Xinu Host of its own that asks.
      (.approvalMismatch, try c.params(kind: .node, onHost: false)),
      (.approvalMismatch, try c.params(bare: true, kind: .node)),
      (.approvalMismatch, try c.params(spoil: { $0.keyId = stranger.approveId })),
    ]
    for (expected, p) in cases { #expect(c.refused(p) == expected) }
    #expect(c.host.state.now.devices[c.mac.id] == nil)
  }

  @Test func aMacThatOnlyHelpsHasNoKeyThatApproves() throws {
    let c = try EnrolCase()
    #expect(c.refused(try c.params(bare: true, kind: .node, onHost: false)) == nil)
    #expect(c.host.state.now.devices[c.mac.id]?.kind == "node")
    #expect(c.host.state.now.activeKey(of: c.mac.id) == nil)
  }

  @Test func aPhoneThatAnotherDeviceAddedIsStoredAsAPhone() throws {
    let c = try EnrolCase()
    #expect(c.refused(try c.params(kind: .phone, onHost: false)) == nil)
    #expect(c.host.state.now.devices[c.mac.id]?.kind == "phone")
    #expect(c.keys[c.mac.approveId]?.state == .active)
    // It does not become a Mac later.
    let next = try c.params(approve: TestDevice("5").approvePub, offerId: "o2")
    #expect(c.refused(next) == .approvalMismatch)
  }

  @Test func aNewKeyDoesNotEnrolItself() throws {
    let c = try EnrolCase()
    #expect(c.refused(try c.params()) == nil)
    let next = TestDevice("5")
    let p = try c.params(signer: c.mac, approve: next.approvePub)
    #expect(c.refused(p) == .badSignature)
  }

  @Test func whatWasRevokedDoesNotComeBack() throws {
    let c = try EnrolCase()
    let p = try c.params()
    #expect(c.refused(p) == nil)
    try c.enrolment.deviceRevoked(c.mac.id, keyIds: [c.mac.approveId])
    #expect(c.refused(p) == .deviceRevoked)
    // The same key under a new device id, and the same device key with a new approval key.
    var moved = p
    moved.deviceId = TestDevice("6").id
    #expect(c.refused(moved) == .deviceRevoked)
    var fresh = try c.params(approve: TestDevice("7").approvePub, offerId: "o2")
    fresh.deviceId = moved.deviceId
    #expect(c.refused(fresh) == .deviceRevoked)
  }

  /// Its answer was lost, so the Mac shows a second code before it has ever called.
  @Test func aFirstKeyThatIsReplacedBeforeItsUseGivesWayAtTheFirstCall() throws {
    let c = try EnrolCase()
    let next = TestDevice("7")
    #expect(c.refused(try c.params()) == nil)
    #expect(c.refused(try c.params(approve: next.approvePub, offerId: "o2")) == nil)
    try c.enrolment.keyRetired(c.mac.approveId, activates: nil)
    #expect(c.keys[next.approveId]?.state == .pending)
    // With the first call, and once more at the next start.
    for _ in 0..<2 {
      try c.enrolment.keyRetired(c.mac.approveId, activates: next.approveId)
      #expect(c.keys[next.approveId]?.state == .active)
    }
    #expect(c.keys[c.mac.approveId]?.state == .retired)
  }

  @Test func anOfferWithoutAnApprovalKeyAddsNone() throws {
    let c = try EnrolCase()
    let p = try c.params(bare: true)
    #expect(c.refused(p) == nil)
    #expect(c.refused(p) == nil)
    #expect(c.host.state.now.devices[c.mac.id] != nil)
    #expect(c.keys.count == 1)
  }

  @Test func aDeviceThatTheOwnerIsAskedAboutSignsNothingForThem() throws {
    let c = try EnrolCase()
    let third = TestDevice("6")
    func signs(_ device: TestDevice, _ state: HelperState) -> ErrorCode? {
      code { try AuthorityVerifier.key(device.approveId, state) }
    }
    #expect(signs(c.phone, c.host.state.now) == nil)
    let first = try c.params()
    #expect(c.refused(first) == nil)
    #expect(signs(c.mac, c.host.state.now) == .policyBlocked)
    // Over a restart of the helper too.
    #expect(signs(c.mac, try StateBox(storage: c.host.storage).now) == .policyBlocked)
    // It may let in another one, about which the owner is asked as well.
    #expect(c.refused(try c.params(of: third, signer: c.mac, offerId: "o2")) == nil)
    #expect(signs(third, c.host.state.now) == .policyBlocked)

    try c.enrolment.deviceVouched(c.mac.id)
    #expect(signs(c.mac, c.host.state.now) == nil)
    #expect(signs(third, c.host.state.now) == .policyBlocked)
    // The same enrolment said again asks nothing anew, and one with another key does.
    #expect(c.refused(first) == nil)
    #expect(signs(c.mac, c.host.state.now) == nil)
    #expect(c.refused(try c.params(approve: TestDevice("7").approvePub, offerId: "o3")) == nil)
    #expect(signs(c.mac, c.host.state.now) == .policyBlocked)

    // One that is not known, or was revoked, gets nothing by it.
    try c.enrolment.deviceRevoked(third.id, keyIds: [])
    try c.enrolment.deviceVouched(third.id)
    try c.enrolment.deviceVouched("dev_unknown")
    #expect(signs(third, c.host.state.now) == .deviceRevoked)
    #expect(c.host.state.now.devices["dev_unknown"] == nil)
  }

  @Test func aDeviceRevokedBeforeItWasEnrolledIsRefused() throws {
    let c = try EnrolCase()
    try c.enrolment.deviceRevoked(c.mac.id, keyIds: [])
    #expect(c.refused(try c.params()) == .deviceRevoked)
  }
}

@Suite("key-ids") struct KeyIdTests {
  private let next = TestDevice("5")

  private func replaced() throws -> EnrolCase {
    let c = try EnrolCase()
    #expect(c.refused(try c.params()) == nil)
    #expect(c.refused(try c.params(approve: next.approvePub, offerId: "o2")) == nil)
    return c
  }

  @Test func aReplacementWaitsForItsSignIn() throws {
    let c = try replaced()
    #expect(c.keys[next.approveId]?.state == .pending)
    #expect(code { try AuthorityVerifier.key(next.approveId, c.host.state.now) } == .badSignature)
    for _ in 0..<2 {
      try c.enrolment.keyRetired(c.mac.approveId, activates: next.approveId)
      #expect(c.keys[next.approveId]?.state == .active)
      #expect(c.keys[c.mac.approveId]?.state == .retired)
    }
  }

  @Test func withoutTheNameNothingBecomesActive() throws {
    let c = try replaced()
    try c.enrolment.keyRetired(c.mac.approveId, activates: nil)
    #expect(c.keys[next.approveId]?.state == .pending)
    // Over a restart of the helper too.
    let after = try StateBox(storage: c.host.storage)
    #expect(after.now.keys[next.approveId]?.state == .pending)
    try Enrolment(state: after).keyRetired(c.mac.approveId, activates: next.approveId)
    #expect(after.now.keys[next.approveId]?.state == .active)
  }

  @Test func aKeyOfAnotherDeviceIsNotActivated() throws {
    let c = try replaced()
    let before = c.host.state.now
    #expect(
      code { try c.enrolment.keyRetired(c.phone.approveId, activates: next.approveId) }
        == .approvalMismatch)
    #expect(
      code { try c.enrolment.keyRetired(c.mac.approveId, activates: "unknown") }
        == .approvalMismatch)
    #expect(c.host.state.now == before)
  }

  @Test func aKeyOfAPairingUnderWayIsNotActivated() throws {
    let c = try replaced()
    try c.host.state.change { $0.keys[next.approveId]?.way = .host }
    #expect(
      code { try c.enrolment.keyRetired(c.mac.approveId, activates: next.approveId) }
        == .approvalMismatch)
  }

  @Test func aDroppedReplacementStaysDropped() throws {
    let c = try replaced()
    try c.enrolment.keyRetired(next.approveId, activates: nil)
    try c.enrolment.keyRetired(c.mac.approveId, activates: next.approveId)
    #expect(c.keys[next.approveId]?.state == .retired)
    #expect(
      c.refused(try c.params(approve: next.approvePub, offerId: "o2")) == .deviceRevoked)
  }

  @Test func aRetiredKeySignsNothingNew() throws {
    let c = try EnrolCase()
    let p = try c.params()
    try c.enrolment.keyRetired(c.phone.approveId, activates: nil)
    #expect(c.refused(p) == .deviceRevoked)
  }
}
