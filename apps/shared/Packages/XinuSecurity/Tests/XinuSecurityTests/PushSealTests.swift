import CryptoKit
import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning

@testable import XinuSecurity

private struct Vectors: Decodable {
  struct Phone: Decodable { let scalar, point, deviceId: String }
  struct Case: Decodable {
    let name: String
    let body: PushBody
    let sealed: PushSealed
  }
  let phone: Phone
  let cases: [Case]

  static func read() throws -> Vectors {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    return try JSONDecoder().decode(
      Vectors.self, from: Data(contentsOf: root.appending(path: "proto/vectors/push-v1.json")))
  }
}

/// Sealed in TypeScript, opened here.
@Suite struct PushSeal {
  private let vault = SoftwareVault()
  private let identities = MemoryIdentityStore()
  private let vectors: Vectors
  private let keys = KeyRef(with: "daemon")

  init() throws {
    vectors = try Vectors.read()
    let secret = try P256.KeyAgreement.PrivateKey(
      rawRepresentation: #require(bytes(ofBase64url: vectors.phone.scalar)))
    vault.state.withLock { [keys] in $0.push[keys] = secret }
    pair(vectors.phone.deviceId)
  }

  private func pair(_ device: DeviceId, previews: Bool? = nil) {
    var identity = Identity(
      place: .name("mac.example.net"), daemonPub: "daemon", deviceId: device, epoch: 1, keys: keys)
    identity.previews = previews
    identities.save(.paired(identity))
  }

  private var reader: PushReader { PushReader(identities: identities, keys: vault) }

  private func pushed(_ sealed: PushSealed) throws -> [AnyHashable: Any] {
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(sealed))
    return ["aps": ["alert": "Xinu Bot"], "x": json]
  }

  @Test func opensWhatTheDaemonSealed() throws {
    #expect(try vault.pushKey(keys)?.publicKey == vectors.phone.point)
    for sample in vectors.cases {
      #expect(try reader.open(pushed(sample.sealed)) == sample.body, "\(sample.name)")
    }
  }

  @Test func saysNoWordsBeforeTheOwnerWantsThem() throws {
    let push = try pushed(vectors.cases[0].sealed)
    let plain = try #require(reader.notice(push))
    #expect(plain.words == nil && plain.badge == 2 && plain.category == "approval")
    pair(vectors.phone.deviceId, previews: true)
    #expect(reader.notice(push)?.words?.title == "Mara asks for your OK")
    #expect(reader.notice(push)?.group == "thr_01JZ0000000000000000000001")
  }

  /// CHANGES 85 (f): nothing changes then, not even the number on the icon.
  @Test func whatIsNotForThisPairingStaysAsItCame() throws {
    let sealed = vectors.cases[0].sealed
    let push = try pushed(sealed)
    var other = sealed
    other.id = "another"
    #expect(reader.notice(try pushed(other)) == nil)
    #expect(reader.notice(["aps": ["alert": "Xinu Bot"]]) == nil)
    #expect(reader.notice(["x": "words"]) == nil)
    pair("dev_01JZ0000000000000000000009")
    #expect(reader.notice(push) == nil)
    identities.save(.wiping(keys.pairing, revoked: false))
    #expect(throws: PushError.notPaired) { try reader.open(push) }
    pair(vectors.phone.deviceId)
    vault.destroy(allBut: nil)
    #expect(throws: PushError.notPaired) { try reader.open(push) }
  }
}
