import CryptoKit
import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuVerify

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
}
