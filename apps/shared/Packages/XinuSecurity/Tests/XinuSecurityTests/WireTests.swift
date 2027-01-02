import CryptoKit
import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuVerify

/// The code that a Mac shows (R-519).
@Suite struct OfferCodes {
  private let key = P256.Signing.PrivateKey()
  private let secret = Data(repeating: 9, count: 32)

  private func offer(_ change: (inout PairingOffer) -> Void = { _ in }) throws -> PairingOffer {
    var offer = PairingOffer(
      offerId: "off_1", name: "Desk Mac", kind: .mac,
      signPub: base64url(key.publicKey.x963Representation),
      link: OfferedLink(
        id: String(repeating: "0a", count: 32),
        relays: [OfferedRelay(kind: .free, url: "https://relay.example.net/")]),
      hostInstalled: false, issuedAt: 1000, expiresAt: 1000 + OfferCode.life, proof: "")
    change(&offer)
    let text = Data(try offerProofText(offer).utf8)
    offer.proof = base64url(try key.signature(for: text).rawRepresentation)
    return offer
  }

  @Test func whatIsShownIsRead() throws {
    let code = OfferCode(try offer(), secret: secret)
    let text = try code.text()
    #expect(text.utf8.count <= OfferCode.longest)
    #expect(OfferCode(scanned: text) == code)
  }

  /// The proof is that of the key in the offer, over all that the owner is asked about.
  @Test func anOfferThatSomebodyChangedIsNone() throws {
    var changed = try offer()
    changed.hostInstalled = true
    #expect(OfferCode(scanned: try OfferCode(changed, secret: secret).text()) == nil)
    changed = try offer()
    changed.name = "Another Mac"
    #expect(OfferCode(scanned: try OfferCode(changed, secret: secret).text()) == nil)
  }

  @Test func onlyAMacShowsOne() throws {
    let phone = try offer { $0.kind = .phone }
    #expect(OfferCode(scanned: try OfferCode(phone, secret: secret).text()) == nil)
    let nowhere = try offer { $0.link = nil }
    #expect(OfferCode(scanned: try OfferCode(nowhere, secret: secret).text()) == nil)
    let noKey = try offer { $0.link?.id = "relay.example.net" }
    #expect(OfferCode(scanned: try OfferCode(noKey, secret: secret).text()) == nil)
    let short = OfferCode(try offer(), secret: Data(repeating: 9, count: 16))
    #expect(OfferCode(scanned: try short.text()) == nil)
    #expect(OfferCode(scanned: "https://example.com/pair?offer=1") == nil)
  }

  /// The word by which the Mac knows its host belongs to one host and one offer.
  @Test func theTagIsThatOfOneHostAndOneOffer() throws {
    let host = base64url(P256.Signing.PrivateKey().publicKey.x963Representation)
    let other = base64url(P256.Signing.PrivateKey().publicKey.x963Representation)
    let code = OfferCode(try offer(), secret: secret)
    let next = OfferCode(try offer { $0.offerId = "off_2" }, secret: secret)
    let tag = try #require(code.tag(for: host))
    let hash = try #require(Wire.keyHash(host))
    let expected = try hostTag(secret, hash, "off_1")
    #expect(tag == expected)
    #expect(code.tag(for: other) != tag && next.tag(for: host) != tag)
  }
}

@Suite struct PairingCodes {
  private let code = base64url(Data(repeating: 7, count: 16))

  private func text(_ host: String, v: Int = 1) -> String {
    #"{"v":\#(v),"host":"\#(host)","daemonKeyHash":"ab","code":"\#(code)"}"#
  }

  @Test func readsOnlyACodeOfXinuHost() {
    #expect(PairingCode(scanned: text("mac.example.net:8443")) != nil)
    #expect(PairingCode(scanned: text("mac.example.net", v: 2)) == nil)
    #expect(PairingCode(scanned: "https://example.com/pair?code=1") == nil)
    for host in ["mac.example.net/path", "user@mac.example.net", "mac.example.net?x=1", ""] {
      #expect(PairingCode(scanned: text(host)) == nil)
    }
  }

  /// One of the two ways, never both and never none, and relays that are reached with TLS.
  @Test func aCodeOfTheLinkNamesAKeyAndItsRelays() throws {
    let key = String(repeating: "0a", count: 32)
    func link(_ id: String, _ relays: [String], and host: String = "") -> String {
      let list = relays.map { #"{"kind":"free","url":"\#($0)"}"# }.joined(separator: ",")
      return
        #"{"v":1,\#(host)"link":{"id":"\#(id)","relays":[\#(list)]},"daemonKeyHash":"ab","code":"\#(code)"}"#
    }
    let relay = "https://relay.example.net"
    let read = try #require(PairingCode(scanned: link(key, [relay, relay])))
    guard case .link(let place)? = read.place else {
      Issue.record("another place")
      return
    }
    #expect(place.id == key && place.relays.map(\.url) == [relay, relay])
    #expect(PairingCode(scanned: try canonicalJson(read)) == read)
    for wrong in [
      link(String(key.dropLast()), [relay]), link(key.uppercased(), [relay]), link(key, []),
      link(key, Array(repeating: relay, count: 5)), link(key, ["http://relay.example.net"]),
      link(key, ["https://user@relay.example.net"]), link(key, ["relay.example.net"]),
      link(key, [relay], and: #""host":"mac.example.net","#),
      #"{"v":1,"daemonKeyHash":"ab","code":"\#(code)"}"#,
    ] {
      #expect(PairingCode(scanned: wrong) == nil, "\(wrong)")
    }
  }

  /// The key of Xinu Host is compressed in the code and has everywhere else the form of every key. A code whose key
  /// cannot be read is none: the phone would else believe later that it had named nobody.
  @Test func aCodeMayNameTheKeyOfXinuHost() throws {
    let key = P256.Signing.PrivateKey().publicKey
    func named(_ sign: String) -> String {
      #"{"v":1,"host":"mac.example.net","daemonKeyHash":"ab","code":"\#(code)","hostSign":"\#(sign)"}"#
    }
    let short = base64url(key.compressedRepresentation)
    #expect(short.count == 44)
    let read = try #require(PairingCode(scanned: named(short)))
    #expect(read.hostSignPub == base64url(key.x963Representation))
    #expect(PairingCode(scanned: text("mac.example.net"))?.hostSignPub == nil)
    let wrong = [
      "", "abc", base64url(key.x963Representation), base64url(key.rawRepresentation),
      base64url(Data([2]) + Data(repeating: 0xff, count: 32)),
    ]
    for sign in wrong { #expect(PairingCode(scanned: named(sign)) == nil, "\(sign)") }
  }

  @Test func digitsComeFromBothKeys() throws {
    let daemon = P256.Signing.PrivateKey().publicKey.x963Representation
    let device = P256.Signing.PrivateKey().publicKey.x963Representation
    let digits = try #require(
      Wire.sixDigits(daemonPub: base64url(daemon), signPub: base64url(device)))
    let number =
      Data(SHA256.hash(data: daemon + device)).prefix(8)
      .reduce(UInt64(0)) { $0 << 8 | UInt64($1) } % 1_000_000
    #expect(digits.count == 6)
    #expect(UInt64(digits) == number)
  }

  /// The same numbers stand in `daemon/test/restore/phone-proof.test.ts`.
  @Test func theProofOfARestoredMacIsTheOneOfTheDaemon() throws {
    let secret = Data(repeating: 7, count: 32)
    #expect(
      try successorProof(secret, nonce: "bm9uY2U", daemonKeyHash: "ab12")
        == "rgdlNDAjzXQpEpQQtJVd6begug9dYdfQHxAGMDnxhTI")
  }

  @Test func requestTextIsStable() {
    let text = Wire.request(
      method: "GET", path: "/v1/sync?after=1", bodyDigest: "d", time: 5, nonce: "n",
      deviceId: "dev", epoch: nil)
    #expect(text == "XINU1\nGET\n/v1/sync?after=1\nd\n5\nn\ndev\n")
  }

  /// Which bytes of which file a part of a copy is, the signature covers. The same text stands in `wire.test.ts`.
  @Test func aPartOfACopyIsSignedWithItsPlace() {
    let text = Wire.request(
      method: "PUT", path: "/v1/restore/staging/blobs:ab.age?from=8388608&of=9000000000",
      bodyDigest: "ab", time: 5, nonce: "n", deviceId: "dev_1", epoch: nil)
    #expect(
      text
        == "XINU1\nPUT\n/v1/restore/staging/blobs:ab.age?from=8388608&of=9000000000\nab\n5\nn\ndev_1\n"
    )
  }
}
