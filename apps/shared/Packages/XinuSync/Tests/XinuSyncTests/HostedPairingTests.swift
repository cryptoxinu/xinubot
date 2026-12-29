import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuSync

/// ST-174, ST-179: a bot on the computer of another person, from the invitation to the first live link.
@MainActor @Suite("join.hosted", .closesFirst) struct HostedPairingTests {
  let mac = FakeDaemon(host: "a.example.net")
  let folder = Opened.folder()
  private func phone() -> Phone { Phone([mac], folder: folder) }

  private static func link(_ link: String, hash: String, host: String = "Robin", more: String = "")
    -> URL?
  {
    let text =
      "{\"v\":1,\"link\":{\"id\":\"\(link)\"},\"daemonKeyHash\":\"\(hash)\",\"hosted\":true,"
      + "\"operatorName\":\"\(host)\"\(more)}"
    return URL(string: "xinubot://join/\(base64url(Data(text.utf8)))")
  }
  private static let hash = String(repeating: "a", count: 64)
  private static func key() throws -> String {
    try #require(LinkKeys.publicKey(of: LinkKeys.newSecret()))
  }

  @Test("join.invitation_only: it names one bot, and no other code passes for it")
  func anInvitationNamesOneBot() throws {
    let (id, other) = (try Self.key(), try Self.key())
    let link = try #require(Self.link(id, hash: Self.hash))
    let invited = try #require(Invitation(link))
    #expect(invited.operatorName == "Robin")
    let code = { (id: String, hash: String) in
      PairingCode(.link(LinkPlace(id: id, relays: [])), daemonKeyHash: hash, code: "")
    }
    #expect(invited.names(code(id, Self.hash)))
    #expect(!invited.names(code(other, Self.hash)))
    #expect(!invited.names(code(id, String(repeating: "b", count: 64))))
    let named = PairingCode(.name("a.example.net"), daemonKeyHash: Self.hash, code: "")
    #expect(!invited.names(named))
  }

  @Test func whatIsNoInvitationOpensNothing() throws {
    let id = try Self.key()
    let wrong = [
      Self.link("short", hash: Self.hash), Self.link(id, hash: "zz"),
      Self.link(id, hash: Self.hash, host: ""),
      Self.link(id, hash: Self.hash, host: "Robin\\nYour own Mac"),
      Self.link(id, hash: Self.hash, host: String(repeating: "x", count: 65)),
      URL(string: "xinubot://join/bm8"), URL(string: "xinubot://join"),
      URL(string: "https://join/bm8"),
    ]
    for url in wrong {
      let link = try #require(url)
      #expect(Invitation(link) == nil, "\(link)")
    }
  }

  @Test("join.wrong_window: with an invitation nobody else hears a word")
  func anotherBotHearsNothing() async throws {
    let phone = phone()
    await phone.client.start()
    let id = try Self.key()
    let link = try #require(Self.link(id, hash: Self.hash))
    let invited = try #require(Invitation(link))
    #expect(phone.client.beginPairing(.first, invitation: invited) == .begun)
    let pairing = try #require(phone.client.pairing)
    #expect(pairing.step == .notice(HostedNotice(host: "Robin")), "before the camera")
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    #expect(await mac.seen.isEmpty, "nothing is scanned under the notice")
    pairing.hasRead()
    #expect(pairing.step == .scan)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    #expect(pairing.step == .failed(.notInvited))
    #expect(await mac.seen.isEmpty)
  }

  @Test(
    "notice.order: who runs the computer comes before the digits, and nothing answers before it is signed"
  )
  func theNoticeComesFirst() async throws {
    await mac.turn { $0.hosted = .init("Robin") }
    let phone = phone()
    await phone.client.start()
    phone.client.beginPairing(.first)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    #expect(pairing.step == .notice(HostedNotice(host: "Robin")))
    await pairing.answer(match: true)
    #expect(pairing.step == .notice(HostedNotice(host: "Robin")), "no digits yet, so no yes")
    pairing.hasRead()
    guard case .match = pairing.step else {
      Issue.record("no digits")
      return
    }
    await pairing.answer(match: true)
    try #require(pairing.step == .done)
    #expect(phone.identity?.hostedBy == "Robin" && phone.identity?.awaitsNotice == true)

    let workspace = try opened(phone.client)
    #expect(workspace.awaitsNotice)
    try await eventually("it waits for the notice") { workspace.link == .noticeWaits }
    let view = try await workspace.installation()
    #expect(view.hosted && view.notice == .pending)
    let notice = HostedNotice(host: "Robin")
    try await workspace.sign(notice, reason: "test")
    try await eventually("live") { workspace.link.isLive }
    #expect(!workspace.awaitsNotice && phone.identity?.awaitsNotice == nil)
    let signed = await mac.hosted?.signed
    #expect(signed?.textDigest == notice.digest && signed?.host == "Robin")
    await workspace.close()
  }

  @Test("put_back.parts: a file of the copy goes up in parts, and each says which bytes it brings")
  func aFileOfTheCopyGoesUpInParts() async throws {
    let phone = phone()
    await phone.client.start()
    let workspace = try await phone.pair(.first, mac)
    let copy = Opened.folder()
    let bytes = Data((0..<10).map { UInt8($0) })
    try FileManager.default.createDirectory(
      at: copy.appending(path: "db"), withIntermediateDirectories: true)
    try bytes.write(to: copy.appending(path: "db/one.enc"))

    let first = try await workspace.bring("db/one.enc", 0..<4, of: 10, from: copy)
    #expect(first == RestorePart(held: 4, whole: false))
    // The same part again is refused with the place to go on from.
    await #expect(throws: DaemonError.self) {
      _ = try await workspace.bring("db/one.enc", 0..<4, of: 10, from: copy)
    }
    let last = try await workspace.bring("db/one.enc", 4..<10, of: 10, from: copy)
    #expect(last == RestorePart(held: 10, whole: true))
    let again = try await workspace.bring("db/one.enc", 10..<10, of: 10, from: copy)
    #expect(again.whole, "without bytes it only asks to look again")
    #expect(await mac.brought == ["db:one.enc": bytes])
    // What is signed is the address, so it is the address that says which bytes these are.
    let paths = await mac.seen.filter { $0.method == "PUT" }.map(\.path)
    #expect(paths.first == "/restore/staging/db:one.enc?from=0&of=10")
    #expect(paths.last == "/restore/staging/db:one.enc?from=10&of=10")

    for name in ["../one.enc", "/one.enc", "db//one.enc", "db/../../one.enc", ""] {
      await #expect(throws: DaemonError.self, "\(name)") {
        _ = try await workspace.bring(name, 0..<1, of: 10, from: copy)
      }
    }
    #expect(await mac.brought.count == 1)
    await workspace.close()
  }

  @Test("recovery.proof: a new phone gets in with the key on the paper, and with no other")
  func theKeyOnThePaperLetsIn() async throws {
    let key = RecoveryKey.make()
    let macKey = bytes(ofBase64url: try key.derive().macKey)
    await mac.turn {
      $0.hosted = .init("Robin")
      $0.hosted?.isFresh = false
      $0.hosted?.macKey = macKey
    }
    let phone = phone()
    await phone.client.start()
    phone.client.beginPairing(.first)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    pairing.hasRead()
    await pairing.answer(match: true)
    #expect(pairing.step == .recovery(nil))
    await pairing.prove(typed: "not a key")
    #expect(pairing.step == .recovery(.typing))
    await pairing.prove(typed: RecoveryKey.make().text)
    #expect(pairing.step == .recovery(.other))
    #expect(phone.identity == nil)
    await pairing.prove(typed: key.text.lowercased())
    #expect(pairing.step == .done)
    // What was typed went nowhere.
    for request in await mac.seen {
      let body = String(decoding: request.body, as: UTF8.self).uppercased()
      #expect(!body.contains(key.groups[0]) || !body.contains(key.groups[1]))
    }
  }

  @Test func withoutARecoveryKeyNobodyNewGetsIn() async throws {
    await mac.turn {
      $0.hosted = .init("Robin")
      $0.hosted?.isFresh = false
    }
    let phone = phone()
    await phone.client.start()
    phone.client.beginPairing(.first)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    pairing.hasRead()
    await pairing.answer(match: true)
    await pairing.prove(typed: RecoveryKey.make().text)
    #expect(pairing.step == .failed(.noRecoveryKey))
  }

  @Test("notice.words_from_app: what is signed is what stood there")
  func theDigestIsOfTheWords() {
    let notice = HostedNotice(host: "Robin")
    #expect(notice.digest == HostedNotice(host: "Robin").digest)
    #expect(notice.digest != HostedNotice(host: "Kim").digest)
    #expect(notice.digest == sha256Hex(([notice.title] + notice.lines).joined(separator: "\n")))
  }

  /// The person agrees to a version there, and does not start it.
  @Test func aReleaseGoesToTheOneWhoRunsTheComputer() throws {
    let body = OwnerBody.release(
      OwnerRelease(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", version: "1.1.0", commit: "", digest: ""))
    #expect(try Workspace.route(of: body).path == "POST /update/start")
    #expect(try Workspace.route(of: body, isHosted: true).path == "POST /installation/ready")
  }
}
