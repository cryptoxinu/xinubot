import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuVerify

@testable import XinuSecurity

/// What a device keeps of its pairing outlives an update of the app.
@Suite struct Identities {
  /// As the app before the link wrote it into the Keychain.
  private static let old = """
    {"auditHash":"h5","auditN":5,"daemonPub":"pub","deviceId":"dev_1","epoch":3,\
    "host":"mac.example.net:8443","keys":{"id":"K1","pairing":"aa.P1"}}
    """

  private func read(_ text: String) throws -> PairingRecord {
    try JSONDecoder().decode(PairingRecord.self, from: Data(text.utf8))
  }

  private func isTheOldOne(_ identity: Identity?) throws {
    let identity = try #require(identity)
    #expect(identity.place == .name("mac.example.net:8443"))
    #expect(identity.daemonPub == "pub" && identity.deviceId == "dev_1" && identity.epoch == 3)
    #expect(identity.keys.pairing == "aa.P1" && identity.keys.id == "K1")
    #expect(identity.auditN == 5 && identity.auditHash == "h5")
    #expect(identity.hostSignPub == nil && identity.gaveSecret == nil)
    #expect(identity.lock == nil)
  }

  @Test func aPairingFromBeforeTheLinkIsRead() throws {
    let paired = try read(#"{"paired":{"_0":\#(Self.old)}}"#)
    try isTheOldOne(paired.identity)
    let refreshing = try read(
      #"{"refreshing":{"_0":\#(Self.old),"to":{"id":"K2","pairing":"aa.P1"}}}"#)
    try isTheOldOne(refreshing.identity)
    guard case .refreshing(_, let next) = refreshing else {
      Issue.record("another step")
      return
    }
    #expect(next.id == "K2")
    // Written again it has the new form, and reads back the same.
    let written = String(decoding: try JSONEncoder().encode(paired), as: UTF8.self)
    #expect(written.contains(#""place""#) && !written.contains(#""host""#))
    #expect(try read(written) == paired)
  }

  @Test func aPairingOverTheLinkReadsBack() throws {
    let place = LinkPlace(
      id: String(repeating: "0a", count: 32),
      relays: [LinkRelay(kind: .free, url: "https://relay.example.net")])
    var identity = try #require(try read(#"{"paired":{"_0":\#(Self.old)}}"#).identity)
    identity.place = .link(place)
    let written = String(
      decoding: try JSONEncoder().encode(PairingRecord.paired(identity)), as: UTF8.self)
    #expect(try read(written) == .paired(identity))
  }

  /// What is needed to pause the Mac before the restored one stays with the pairing, and an older record has none.
  @Test func theEarlierMacReadsBack() throws {
    var identity = try #require(try read(#"{"paired":{"_0":\#(Self.old)}}"#).identity)
    #expect(identity.earlier == nil)
    identity.earlier = EarlierPairing(identity, linkSecret: Data(repeating: 7, count: 32), since: 9)
    let written = String(
      decoding: try JSONEncoder().encode(PairingRecord.paired(identity)), as: UTF8.self)
    let earlier = try #require(try read(written).identity?.earlier)
    #expect(earlier.deviceId == "dev_1" && earlier.epoch == 3 && earlier.daemonPub == "pub")
    #expect(earlier.linkSecret == Data(repeating: 7, count: 32) && earlier.since == 9)
  }

  /// Until the store has moved, both names are known, and the new one counts.
  @Test func aMoveToTheRestoredMacReadsBack() throws {
    let before = try #require(try read(#"{"paired":{"_0":\#(Self.old)}}"#).identity)
    var after = Identity(
      place: .name("new.example.net"), daemonPub: "other", deviceId: "dev_2", epoch: 4,
      keys: KeyRef(with: "other"))
    after.hostSignPub = "sign"
    after.gaveSecret = true
    let moving = PairingRecord.moving(from: before, to: after, isProven: true)
    let written = String(decoding: try JSONEncoder().encode(moving), as: UTF8.self)
    #expect(try read(written) == moving && moving.identity == after)
    after.auditN = 6
    #expect(moving.with(after) == .moving(from: before, to: after, isProven: true))
  }

  /// The Keychain is the only place that knows it at the next start, so every field has to come back.
  @Test func nothingOfAPairingIsForgotten() throws {
    var identity = try #require(try read(#"{"paired":{"_0":\#(Self.old)}}"#).identity)
    identity.auditEpoch = 3
    identity.auditNote = .restored(lost: 2)
    identity.previews = true
    identity.awaitsNotice = true
    identity.hostedBy = "Test host"
    identity.knownDevices = ["dev_2"]
    identity.arrivals = ["dev_3": 7]
    identity.hostSignPub = "sign"
    identity.gaveSecret = true
    identity.nearMe = true
    identity.lock = KnownLock(isOn: true, idleMinutes: 15, hasPin: true, pinRests: false)
    identity.link = LinkView(choice: .own, rev: 1, relays: [], freeOn: true, spent: false)
    var earlier = EarlierPairing(
      identity, linkSecret: Data(repeating: 7, count: 32), since: 9)
    earlier.keys = KeyRef(for: identity.pairing)
    identity.earlier = earlier
    #expect(identity.allKeys.first == identity.keys && identity.allKeys.last == earlier.keys)
    let fields = [Mirror(reflecting: identity), Mirror(reflecting: earlier)].flatMap(\.children)
    for field in fields {
      #expect("\(field.value)" != "nil", "fill in \(field.label ?? "") above")
    }
    let written = String(
      decoding: try JSONEncoder().encode(PairingRecord.paired(identity)), as: UTF8.self)
    #expect(try read(written) == .paired(identity))
  }

  @Test func aPairingThatNamesNoHostIsNone() {
    let text = Self.old.replacing(#""host":"mac.example.net:8443","#, with: "")
    #expect(throws: DecodingError.self) { try read(#"{"paired":{"_0":\#(text)}}"#) }
  }
}
