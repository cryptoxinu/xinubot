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

  @Test func aPictureBelongsToOneBotAndOnePairing() throws {
    let pictures = try #require(identities.noticePictures)
    let digest = String(repeating: "a", count: 64)
    var body = vectors.cases[0].body
    body.bot = "mara"
    body.picture = digest
    let needs = Data([1])
    let done = Data([2])
    try pictures.keep(needs: needs, done: done, bot: "mara", digest: digest, for: keys)
    #expect(identities.preview(body, for: keys).picture == nil)
    pair(vectors.phone.deviceId, previews: true)
    #expect(identities.preview(body, for: keys).picture == needs)
    #expect(identities.preview(body, for: KeyRef(with: "another")).picture == nil)
    body.kind = "answer"
    #expect(identities.preview(body, for: keys).picture == done)
    for kind in ["private", "notice", "device", "reminder", "withdraw"] {
      body.kind = kind
      #expect(identities.preview(body, for: keys).picture == nil)
    }
    body.kind = "answer"
    body.bot = "another"
    #expect(identities.preview(body, for: keys).picture == nil)
    body.bot = "mara"
    body.picture = nil
    #expect(identities.preview(body, for: keys).picture == nil)
    body.picture = String(repeating: "b", count: 64)
    #expect(identities.preview(body, for: keys).picture == nil)
    body.picture = digest
    body.body = Notice.plainBody
    #expect(identities.preview(body, for: keys).picture == nil)

    // A real box without an avatar never borrows the fields next to it.
    var payload = try pushed(vectors.cases[0].sealed)
    payload["bot"] = "mara"
    payload["picture"] = digest
    let opened = try #require(reader.notice(payload))
    #expect(opened.words != nil && opened.picture == nil)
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
    vault.destroy(allBut: [])
    #expect(throws: PushError.notPaired) { try reader.open(push) }
  }
}
