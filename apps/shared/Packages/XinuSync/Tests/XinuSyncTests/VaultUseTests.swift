import CryptoKit
import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVaultBox
import XinuVerify

@testable import XinuSync

/// One use of an item after a yes, from the card to what goes to the Mac (L82, rule 14).
@MainActor @Suite(.closesFirst) struct VaultUseTests {
  let daemon = FakeDaemon()
  /// Of Xinu Host, for one act.
  let key = P256.KeyAgreement.PrivateKey()

  private func open(_ item: VaultItem = login()) async throws -> (Device, Workspace) {
    let device = try await Device(daemon, id: "dev_1")
    try await daemon.setUpVault(for: "dev_1", vaultPub: device.vault.vaultKey(device.keys))
    try await daemon.keep(item, madeUpLogin)
    let workspace = try await device.open()
    try await eventually("the list") { workspace.secrets.item(item.id) != nil }
    return (device, workspace)
  }

  private var content: ActionContent {
    ActionContent(
      tool: "sign_in", operation: "sign_in", bot: "sage", space: "personal", machine: "host",
      binding: 1,
      target: [
        "item": .string("itm_1"), "version": .integer(1),
        "fields": .array([.string("user"), .string("password")]),
        "place": .object(["kind": .string("site"), "origin": .string("https://shop.example")]),
      ], payloadSha256: sha256Hex("Sign in"))
  }

  /// The card as the daemon draws it, with an offer that `signer` has signed.
  private func card(
    signer: P256.Signing.PrivateKey? = nil, shown: (inout VaultUseShown) -> Void = { _ in },
    offer change: (inout VaultOffer) -> Void = { _ in }
  ) async throws -> CardRecord {
    let host = await daemon.room.signer
    let digest = try actionDigest(content)
    var offer = VaultOffer(
      item: "itm_1", version: 1, digest: digest,
      pub: base64url(key.publicKey.x963Representation), until: Date().millis + 300_000)
    change(&offer)
    let text = try canonicalJson(offer)
    let signature = try (signer ?? host).signature(for: Data(text.utf8)).rawRepresentation
    var use = VaultUseShown(
      item: "itm_1", version: 1, kind: .login, title: "Shop", hint: VaultHint(user: "sam"),
      fields: ["user", "password"], place: shop,
      offer: VaultWord(body: text, signature: base64url(signature)))
    shown(&use)
    return CardRecord(
      id: "crd_1", threadId: thread, state: .open, createdBy: .engine,
      body: .approval(
        ApprovalCard(
          actionId: "act_1", summary: "", target: content.target, machine: "host",
          payload: "Sign in", digestInput: try canonicalJson(content),
          expiresAt: Date().millis + 300_000, epoch: 1, policyVersion: 1, rule: "", floor: true,
          earlier: [], choices: [.once, .deny], covers: [], vault: use)))
  }

  private func allow(
    _ workspace: Workspace, _ card: CardRecord, always: Bool = false
  ) async throws -> Bool {
    await daemon.add(card: card)
    try await eventually("the card") { try await workspace.store.card(card.id) != nil }
    let approval = try verify(card)
    return try await workspace.allowUse(
      approval, always: always ? #require(workspace.secrets.alwaysWish(for: approval)) : nil,
      reason: "Sign in", thread: card.threadId, card: card.id)
  }

  private func decisions() async throws -> [DecisionRequest] {
    try await daemon.seen.filter { $0.path.hasSuffix("/decision") }
      .map { try JSONDecoder().decode(DecisionRequest.self, from: $0.body) }
  }
  private func prompts(_ device: Device) -> [String] { device.vault.state.withLock { $0.prompts } }

  /// One face signs the yes and wraps the key of the item, which opens for this act and for no other.
  @Test func aYesTakesTheKeyForThisActAlone() async throws {
    let (device, workspace) = try await open()
    #expect(try await allow(workspace, card()))
    try await eventually("the yes") { try await decisions().count == 1 }
    let sent = try await decisions()[0]
    #expect(sent.decision == .once && sent.authority != nil && prompts(device) == ["Sign in"])
    let wrap = try #require(sent.vaultWrap)
    let kept = await daemon.room.kept[0]
    let envelope = try #require(kept.envelope)
    let digest = try actionDigest(content)
    let found = try VaultBox.unwrap(
      wrap, with: key, VaultBox.releaseHeader(envelope, digest: digest))
    #expect(found == kept.key)
    #expect(throws: (any Error).self) {
      try VaultBox.unwrap(
        wrap, with: key, VaultBox.releaseHeader(envelope, digest: sha256Hex("another act")))
    }
    #expect(await daemon.room.kept[0].item.choice == .ask)
    let all = await daemon.seen.map { String(decoding: $0.body, as: UTF8.self) }.joined()
    #expect(!all.contains(madeUpSecret))
    await workspace.close()
  }

  /// No key goes to anybody but Xinu Host, and nobody is asked for a face for such an offer.
  @Test func anOfferOfAnotherIsRefused() async throws {
    let (device, workspace) = try await open()
    let other = sha256Hex("another act")
    let cards = [
      try await card(signer: P256.Signing.PrivateKey()),
      try await card(offer: { $0.digest = other }),
      try await card(offer: { $0.version = 2 }),
      try await card(offer: { $0.item = "itm_2" }),
    ]
    for card in cards {
      await #expect(throws: VaultProblem.notTheMac) { try await allow(workspace, card) }
    }
    let late = try await card(offer: { $0.until = Date().millis - 1 })
    await #expect(throws: GateError.expired) { try await allow(workspace, late) }
    #expect(prompts(device).isEmpty)
    #expect(try await decisions().isEmpty)
    await workspace.close()
  }

  /// The card names another item than the one that is opened.
  @Test func anotherNameIsRefused() async throws {
    let (device, workspace) = try await open()
    let card = try await card(shown: { $0.title = "Bank" })
    await #expect(throws: VaultProblem.changed) { try await allow(workspace, card) }
    #expect(prompts(device).isEmpty)
    let place = try await self.card(shown: {
      $0.place = .site(SitePlace(origin: "https://shop.example.net"))
    })
    #expect(throws: VerifyError.targetMismatch) { try verify(place) }
    let none = try await self.card(shown: { $0.offer = nil })
    #expect(try verify(none).choices == [.deny])
    await workspace.close()
  }

  /// L83: the sheet offers this sum rounded up to the next ten, three times that a month, and this shop alone.
  @Test func theFirstPurchaseOffersItsLimit() throws {
    func limit(_ total: Int, _ currency: String = "EUR") -> CardLimit? {
      CardLimit(
        for: Payment(intent: "cart-1", total: total, currency: currency), at: "https://shop.example"
      )
    }
    let shops = ["https://shop.example"]
    #expect(
      limit(1840) == CardLimit(perPurchase: 2000, perMonth: 6000, currency: "EUR", shops: shops))
    #expect(limit(2000)?.perPurchase == 2000)
    #expect(limit(1841, "JPY")?.perPurchase == 1850)
    #expect(limit(0) == nil)
  }

  /// "Always at" its place under the same face, for the bots and the places that the item has.
  @Test func alwaysIsSignedWithTheSameFace() async throws {
    let (device, workspace) = try await open()
    #expect(try await allow(workspace, card(), always: true))
    #expect(prompts(device) == ["Sign in"])
    let item = await daemon.room.kept[0].item
    #expect(item.choice == .always && item.places == [shop] && item.everyBot)
    #expect(await daemon.room.ways["itm_1"] != nil)
    await workspace.close()
  }

  /// The line would say less than is signed.
  @Test func alwaysIsNotOfferedForMoreThanThisPlace() async throws {
    let more = VaultPlace.site(SitePlace(origin: "https://pay.example"))
    let (_, workspace) = try await open(login("itm_1", .ask, places: [shop, more]))
    let approval = try await verify(card())
    #expect(workspace.secrets.alwaysWish(for: approval) == nil)
    await workspace.close()
  }
}
