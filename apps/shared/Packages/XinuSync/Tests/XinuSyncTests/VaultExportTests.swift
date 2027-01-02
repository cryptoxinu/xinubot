import CryptoKit
import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuSync
@testable import XinuVaultBox

/// Rule 35: the whole vault in one file, made on the owner's device. Every value in it is made up.
@MainActor @Suite struct VaultExportTests {
  let daemon = FakeDaemon()

  private func rail() -> VaultItem {
    var item = login("itm_2")
    item.title = "Rail"
    return item
  }

  /// Opens a file of `age` that is one piece long.
  private func opened(_ file: Data, _ passphrase: String) throws -> Data {
    let head = String(decoding: file, as: UTF8.self).split(separator: "\n").prefix(4).map(
      String.init)
    let first = head[1].split(separator: " ").map(String.init)
    func bytes(_ text: String) throws -> Data {
      try #require(
        Data(base64Encoded: text + String(repeating: "=", count: (4 - text.count % 4) % 4)))
    }
    let key = try Scrypt.key(
      SecretBytes(copying: passphrase.utf8),
      salt: Data("age-encryption.org/v1/scrypt".utf8) + bytes(first[2]),
      work: try #require(Int(first[3])))
    let fileKey = try ChaChaPoly.open(
      ChaChaPoly.SealedBox(combined: Data(count: 12) + bytes(head[2])), using: key)
    let body = file.dropFirst(head.reduce(0) { $0 + $1.utf8.count + 1 })
    let payload = HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: fileKey), salt: body.prefix(16),
      info: Data("payload".utf8), outputByteCount: 32)
    let last = Data(count: 11) + [1]
    return try ChaChaPoly.open(
      ChaChaPoly.SealedBox(combined: last + body.dropFirst(16)), using: payload)
  }

  /// `export.passphrase`: one gesture, everything is in the file, and it opens with the words alone. The Mac gets nothing.
  @Test func oneFileWithEverythingInIt() async throws {
    let device = try await Device(daemon, id: "dev_1", clock: StoppedClock())
    try await daemon.setUpVault(for: "dev_1", vaultPub: device.vault.vaultKey(device.keys))
    try await daemon.keep(login(), madeUpLogin)
    try await daemon.keep(rail(), madeUpLogin)
    let workspace = try await device.open()
    let desk = try #require(workspace.secrets)
    try await eventually("the list") { desk.content.items.count == 2 }
    desk.exportWork = 4
    let sent = await daemon.seen.count { $0.method != "GET" }

    let made = try await desk.export(with: "words of my own é", reason: "Save a copy of your vault")
    #expect(made.count == 2 && made.left.isEmpty)
    #expect(device.vault.state.withLock { $0.prompts } == ["Save a copy of your vault"])
    #expect(await daemon.seen.count { $0.method != "GET" } == sent)
    for value in madeUpLogin.map(\.value) + ["Rail"] {
      #expect(made.file.range(of: Data(value.utf8)) == nil)
    }

    struct Content: Decodable {
      struct Item: Decodable {
        struct Field: Decodable { let name, value: String, secret: Bool }
        let title, kind: String, sites: [String], fields: [Field]
      }
      let format: String
      let items: [Item]
    }
    // The same letters in the other form of Unicode are the same words.
    let plain = try opened(made.file, "words of my own \u{e9}")
    let content = try JSONDecoder().decode(Content.self, from: plain)
    #expect(content.format == "xinu-vault/1")
    #expect(content.items.map(\.title).sorted() == ["Rail", "Shop"])
    #expect(content.items[0].fields.first { $0.name == "password" }?.value == madeUpSecret)
    #expect(content.items[0].fields.first { $0.name == "password" }?.secret == true)
    #expect(throws: (any Error).self) { try opened(made.file, "words of my own") }
    await workspace.close()
  }

  /// What this device cannot open is named and left out, so that nobody takes the file for the whole.
  @Test func whatDoesNotOpenIsNamed() async throws {
    let device = try await Device(daemon, id: "dev_1", clock: StoppedClock())
    try await daemon.setUpVault(for: "dev_1", vaultPub: device.vault.vaultKey(device.keys))
    try await daemon.keep(login(), madeUpLogin)
    try await daemon.keep(rail(), madeUpLogin)
    await daemon.turn {
      let other = $0.room.kept[0].envelope?.sealed ?? ""
      $0.room.kept[1].envelope?.sealed = other
    }
    let workspace = try await device.open()
    let desk = try #require(workspace.secrets)
    try await eventually("the list") { desk.content.items.count == 2 }
    desk.exportWork = 4
    let made = try await desk.export(with: "words of my own", reason: "Save a copy of your vault")
    #expect(made.count == 1 && made.left == ["Rail"])
    await workspace.close()
  }
}
