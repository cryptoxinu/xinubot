import CryptoKit
import Foundation
import Testing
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
    let secret = base64url(Data(repeating: 7, count: 32))
    #expect(
      try successorProof(secret: secret, nonce: "bm9uY2U", daemonKeyHash: "ab12")
        == "rgdlNDAjzXQpEpQQtJVd6begug9dYdfQHxAGMDnxhTI")
    #expect(try successorProof(secret: "short", nonce: "bm9uY2U", daemonKeyHash: "ab12") == nil)
  }

  @Test func requestTextIsStable() {
    let text = Wire.request(
      method: "GET", path: "/v1/sync?after=1", bodyDigest: "d", time: 5, nonce: "n",
      deviceId: "dev", epoch: nil)
    #expect(text == "XINU1\nGET\n/v1/sync?after=1\nd\n5\nn\ndev\n")
  }
}
