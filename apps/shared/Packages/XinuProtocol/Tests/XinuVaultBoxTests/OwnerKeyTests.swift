import CryptoKit
import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// A key that lies in memory, as a device or a Mac would hold it in its Enclave.
private struct Holder: VaultKeyHolder {
  let key = P256.KeyAgreement.PrivateKey()
  var pub: String { base64url(key.publicKey.x963Representation) }
  func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
    try HPKE.Recipient(
      privateKey: key, ciphersuite: VaultBox.suite, info: info, encapsulatedKey: encapsulated)
  }
}

@Suite("vault.owner_key") struct OwnerKeyTests {
  private func envelope(for owner: OwnerKey) throws -> VaultEnvelope {
    let key = SymmetricKey(size: .bits256)
    var e = VaultEnvelope(
      installation: base64url(Data(repeating: 1, count: 16)),
      item: "itm_" + String(repeating: "0", count: 26), version: 2, space: "personal", kind: .wifi,
      fields: [.init(name: "password", secret: true)], sealed: "")
    let value = VaultFieldBytes(
      name: "password", secret: true, value: SecretBytes(copying: "made-Up-9".utf8))
    e.sealed = try VaultBox.seal([value], key, VaultBox.header(e))
    let point = try #require(bytes(ofBase64url: owner.pub))
    e.owner = try VaultBox.wrap(key, to: .init(x963Representation: point), VaultBox.header(e))
    return e
  }

  @Test func aDeviceOpensAnItemWithItsWrapAlone() throws {
    let device = Holder()
    let made = OwnerKey()
    let e = try envelope(for: made)
    let wrap = try made.wrapped(for: device.pub)
    let owner = try OwnerKey(wrap, for: made.pub, with: device)
    #expect(try owner.open(e).map { try $0.value.text() } == ["made-Up-9"])
    #expect(throws: VaultBroken.self) { try OwnerKey(wrap, for: made.pub, with: Holder()) }
    // A wrap that somebody put in the place of this one, of a key of their own.
    let other = try OwnerKey().wrapped(for: device.pub)
    #expect(throws: VaultBroken.self) { try OwnerKey(other, for: made.pub, with: device) }
    #expect(throws: VaultBroken.self) { try OwnerKey().open(e) }
  }

  @Test func theWrapForTheMacOpensThisVersionAlone() throws {
    let host = Holder()
    let owner = OwnerKey()
    let e = try envelope(for: owner)
    let wrap = try VaultWrap(try owner.hostWrap(of: e, for: host.pub), for: host.pub)
    let key = try VaultBox.unwrap(wrap, with: host, VaultBox.header(e))
    #expect(try VaultBox.open(e, key).map { try $0.value.text() } == ["made-Up-9"])
    var next = e
    next.version = 3
    #expect(throws: VaultBroken.self) {
      try VaultBox.unwrap(wrap, with: host, VaultBox.header(next))
    }
    #expect(throws: VaultBroken.self) { try VaultWrap("no wrap", for: host.pub) }
  }
}
