import CryptoKit
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

@testable import HelperCore

/// The helper with a phone that was paired here, and that phone with the owner's key.
private struct Bench {
  let host = SoftwareHostKey()
  let vault = MemoryVault()
  let clock = TestClock()
  let phone = TestDevice("A")
  let owner = OwnerKey()
  let state: StateBox
  let sealer: VaultSealer
  let item = "itm_" + String(repeating: "0", count: 26)

  init() throws {
    state = try StateBox(storage: MemoryStorage())
    sealer = VaultSealer(host: host, vault: vault, state: state, clock: clock)
    let phone = phone
    try state.change { state in
      state.epoch = 7
      state.devices[phone.id] = .init(name: "a", kind: "phone", signPub: phone.signPub)
      state.keys[phone.approveId] = .init(
        deviceId: phone.id, pub: phone.approvePub, state: .active, way: .host)
    }
  }

  var hostPub: String { get throws { base64url(try host.publicKey().x963Representation) } }
  var later: Int { clock.now().millis + 60_000 }

  func sign(_ body: some Encodable, by key: P256.Signing.PrivateKey? = nil) throws -> OwnerSigned {
    let text = try canonicalJson(body)
    return .init(
      body: text, keyId: phone.approveId, signature: try signature(text, key ?? phone.approve))
  }
  func setupBody(_ pub: String? = nil, nonce: String = "n-setup", epoch: Int = 7)
    -> OwnerVaultSetup
  {
    .init(
      expiresAt: later, epoch: epoch, deviceId: phone.id, nonce: nonce, ownerPub: pub ?? owner.pub,
      wraps: [.init(deviceId: phone.id, vaultPub: "", wrap: "", proof: "")])
  }
  @discardableResult
  func setUp(_ owner: OwnerSigned) async throws -> VaultKeysResult {
    try fromJSON(
      VaultKeysResult.self,
      try await sealer.handle(.vaultSetup, try jsonValue(VaultSetupParams(owner: owner))))
  }
  /// For the owner's key as the daemon knows it, unless the test names another.
  func seal(
    _ value: String = "made-Up-9", known: [VaultKnown] = [], for ownerPub: String? = nil
  ) async throws -> VaultSealed {
    let field = JSONValue.object([
      "name": .string("password"), "secret": .bool(true), "value": .string(value),
    ])
    let one: JSONObject = [
      "item": .string(item), "kind": .string("wifi"), "fields": .array([field]),
      "said": .array([.string(value)]), "known": try jsonValue(known),
    ]
    let answer = try await sealer.handle(
      .vaultSeal,
      .object([
        "op": .string("op-1"), "space": .string("personal"), "items": .array([.object(one)]),
        "ownerPub": .string(ownerPub ?? owner.pub),
      ]))
    return try #require(try fromJSON(VaultSealResult.self, answer).items.first)
  }
  func choiceBody(
    _ choice: OwnerVaultChoice.Choice, _ scope: VaultScope, wrap: String? = nil, version: Int = 1,
    nonce: String = "n-1", count: Int? = nil
  ) -> OwnerVaultChoice {
    .init(
      expiresAt: later, epoch: 7, deviceId: phone.id, nonce: nonce, item: item, version: version,
      count: count ?? next, choice: choice, places: scope.places, everyBot: scope.everyBot,
      bots: scope.bots,
      limit: scope.limit, hostWrap: wrap)
  }
  /// The number that the next choice for the item has.
  var next: Int { state.now.chosen(item).count + 1 }
  func choose(
    _ choice: VaultChoice, _ scope: VaultScope, _ owner: OwnerSigned? = nil,
    envelope: VaultEnvelope? = nil, open: [VaultSettleItem] = [], count: Int? = nil
  ) async throws -> VaultChooseResult {
    let signed = try owner.map {
      try JSONDecoder().decode(OwnerVaultChoice.self, from: Data($0.body.utf8)).count
    }
    let params = VaultChooseParams(
      item: item, choice: choice, count: count ?? signed ?? next, scope: scope, owner: owner,
      envelope: envelope, open: open)
    return try fromJSON(
      VaultChooseResult.self, try await sealer.handle(.vaultChoose, try jsonValue(params)))
  }
  func opens(_ e: VaultEnvelope, _ wrap: VaultWrap) -> String? {
    let header = VaultBox.header(e)
    guard let key = try? VaultBox.unwrap(wrap, with: host, header) else { return nil }
    return try? VaultBox.open(e, key).first?.value.text()
  }
}

private let mara = VaultScope(
  places: [.site(.init(origin: "https://shop.example"))], everyBot: false, bots: ["mara"])

@Suite("keys.setup") struct VaultSetupTests {
  @Test func theOwnersKeyComesOnceAndOnlySigned() async throws {
    let b = try Bench()
    let body = b.setupBody()
    #expect(try await b.sealer.handle(.vaultKeys, .object([:])).fields["ownerPub"] == nil)
    // By another key, for another epoch, and of another kind.
    let forged = try b.sign(body, by: .init())
    #expect(await lateCode { try await b.setUp(forged) } == .badSignature)
    let old = try b.sign(b.setupBody(epoch: 6))
    #expect(await lateCode { try await b.setUp(old) } == .staleEpoch)
    let other = try b.sign(b.choiceBody(.ask, mara))
    #expect(await lateCode { try await b.setUp(other) } == .approvalMismatch)
    #expect(try b.vault.read(VaultSealer.ownerName) == nil)

    let signed = try b.sign(body)
    let keys = try await b.setUp(signed)
    let hostPub = try b.hostPub
    #expect(keys.ownerPub == b.owner.pub && keys.hostPub == hostPub)
    // The answer was lost, so the daemon asks again.
    #expect(try await b.setUp(signed) == keys)
    let second = try b.sign(b.setupBody(OwnerKey().pub, nonce: "n-2"))
    #expect(await lateCode { try await b.setUp(second) } == .conflict)
    #expect(try await b.setUp(signed) == keys)
  }

  @Test func aRevokedPhoneSetsUpNothing() async throws {
    let b = try Bench()
    let signed = try b.sign(b.setupBody())
    try Enrolment(state: b.state).deviceRevoked(b.phone.id, keyIds: [])
    #expect(await lateCode { try await b.setUp(signed) } == .deviceRevoked)
  }
}

@Suite("keys.last_device") struct NobodyOpensTests {
  /// The daemon names the key that a device still holds. For another one nobody could open what is sealed.
  @Test func anItemForAKeyThatNoDeviceHoldsStaysOpenForThisMac() async throws {
    let b = try Bench()
    try await b.setUp(b.sign(b.setupBody()))
    for other in [OwnerKey().pub, ""] {
      let sealed = try await b.seal(for: other)
      let envelope = try #require(sealed.envelope)
      #expect(envelope.owner == nil)
      #expect(b.opens(envelope, try #require(sealed.hostWrap)) == "made-Up-9")
    }
    #expect(try await b.seal().hostWrap == nil)
  }
}

@Suite("vault.choice") struct VaultChoiceTests {
  private func ready() async throws -> (Bench, VaultEnvelope) {
    let b = try Bench()
    try await b.setUp(b.sign(b.setupBody()))
    let sealed = try await b.seal()
    #expect(sealed.hostWrap == nil)
    return (b, try #require(sealed.envelope))
  }
  private func always(
    _ b: Bench, _ e: VaultEnvelope, _ scope: VaultScope = mara, nonce: String = "n-1"
  )
    async throws -> VaultWrap
  {
    let wrap = try b.owner.hostWrap(of: e, for: b.hostPub)
    let signed = try b.sign(b.choiceBody(.always, scope, wrap: wrap, nonce: nonce))
    let answer = try await b.choose(.always, scope, signed, envelope: e)
    return try #require(answer.hostWrap)
  }

  @Test func alwaysNeedsASignatureThatCoversJustThis() async throws {
    let (b, e) = try await ready()
    #expect(await lateCode { try await b.choose(.always, mara, envelope: e) } == .needsApproval)
    let wrap = try b.owner.hostWrap(of: e, for: b.hostPub)
    let signed = try b.sign(b.choiceBody(.always, mara, wrap: wrap))
    // The daemon says something wider than the owner signed.
    let wide = VaultScope(places: mara.places, everyBot: true, bots: [])
    #expect(
      await lateCode { try await b.choose(.always, wide, signed, envelope: e) } == .approvalMismatch
    )
    // A wrap of another item, and another version.
    var next = e
    next.version = 2
    #expect(
      await lateCode { try await b.choose(.always, mara, signed, envelope: next) }
        == .approvalMismatch)
    let junk = try b.sign(b.choiceBody(.always, mara, wrap: "AA.AA", nonce: "n-0"))
    #expect(
      await lateCode { try await b.choose(.always, mara, junk, envelope: e) } == .vaultUnavailable)
    #expect(b.state.now.chosen(b.item).choice == .ask)

    let given = try await b.choose(.always, mara, signed, envelope: e)
    #expect(try b.opens(e, #require(given.hostWrap)) == "made-Up-9")
    #expect(b.state.now.chosen(b.item).scope == mara)
    // The same request again, and then the same signature after the choice was taken back.
    #expect(try await b.choose(.always, mara, signed, envelope: e) == given)
    _ = try await b.choose(.ask, mara)
    #expect(await lateCode { try await b.choose(.always, mara, signed, envelope: e) } == .conflict)
    #expect(b.state.now.chosen(b.item).choice == .ask)
  }

  @Test func backToAskNeedsNoSignatureAndLeavesTheMacNoWayIn() async throws {
    let (b, e) = try await ready()
    let wrap = try await always(b, e)
    let said = try VaultBox.sealSaid(
      [SecretBytes(copying: "its words".utf8)],
      VaultBox.unwrap(wrap, with: b.host, VaultBox.header(e)),
      VaultBox.header(e))
    let open = VaultSettleItem(envelope: e, hostWrap: wrap, said: [said])
    let answer = try await b.choose(.ask, mara, open: [open])
    #expect(b.state.now.chosen(b.item).choice == .ask)
    let sealed = try #require(answer.items.first?.envelope)
    #expect(answer.items.first?.said?.count == 1)
    // The old wrap opens nothing of the new envelope, and the owner opens it as before.
    #expect(b.opens(sealed, wrap) == nil && b.opens(e, wrap) == "made-Up-9")
    #expect(try b.owner.open(sealed).map { try $0.value.text() } == ["made-Up-9"])
    // The next version has no way in for this Mac either.
    let known = VaultKnown(envelope: sealed, newest: 1, named: true)
    #expect(try await b.seal("made-Up-10", known: [known]).hostWrap == nil)
  }

  @Test func whatIsNarrowerNeedsNoSignature() async throws {
    let (b, e) = try await ready()
    let limit = CardLimit(perPurchase: 10_000, perMonth: 50_000, currency: "EUR")
    let two = VaultScope(places: mara.places, everyBot: false, bots: ["kim", "mara"], limit: limit)
    _ = try await always(b, e, two)
    var less = two
    less.bots = ["mara"]
    less.limit?.perPurchase = 5_000
    _ = try await b.choose(.always, less)
    #expect(b.state.now.chosen(b.item).scope == less)
    var other = less
    other.limit?.currency = "USD"
    var free = less
    free.limit = nil
    var shops = less
    shops.places = [.site(.init(origin: "https://other.example"))]
    for wider in [two, other, free, shops] {
      #expect(await lateCode { try await b.choose(.always, wider) } == .needsApproval)
    }
    // "Never", and from there "Ask me" is more again.
    _ = try await b.choose(.never, less)
    #expect(await lateCode { try await b.choose(.ask, less) } == .needsApproval)
    _ = try await b.choose(.ask, less, b.sign(b.choiceBody(.ask, less, nonce: "n-3")))
    #expect(b.state.now.chosen(b.item).choice == .ask)
  }

  @Test func whatIsForgottenIsAtAskAgain() async throws {
    let (b, e) = try await ready()
    _ = try await always(b, e)
    _ = try await b.sealer.handle(.vaultForget, .object(["item": .string(b.item)]))
    // The mark stays: neither a signature from before nor a new one is taken for this id (VK-14).
    #expect(b.state.now.chosen(b.item).gone == true)
    let wrap = try b.owner.hostWrap(of: e, for: b.hostPub)
    let late = try b.sign(b.choiceBody(.always, mara, wrap: wrap, nonce: "n-late"))
    #expect(await lateCode { try await b.choose(.always, mara, late, envelope: e) } == .notFound)
    #expect(await lateCode { try await b.choose(.ask, mara) } == .notFound)
    #expect(b.state.now.chosen(b.item).choice == .never)
  }

  /// The signed "Always" was held back, by a slow line or by a daemon that nobody should trust (VK-4, VK-13).
  @Test func theLastWordOfTheOwnerWins() async throws {
    let (b, e) = try await ready()
    let wrap = try b.owner.hostWrap(of: e, for: b.hostPub)
    let held = try b.sign(b.choiceBody(.always, mara, wrap: wrap, count: 1))
    _ = try await b.choose(.never, mara, count: 1)
    #expect(await lateCode { try await b.choose(.always, mara, held, envelope: e) } == .conflict)
    // The other way round, the one with the same number that lets bots do less still counts.
    let second = try b.sign(b.choiceBody(.always, mara, wrap: wrap, nonce: "n-2", count: 2))
    _ = try await b.choose(.always, mara, second, envelope: e)
    _ = try await b.choose(.ask, mara, count: 2)
    #expect(await lateCode { try await b.choose(.always, mara, second, envelope: e) } == .conflict)
    #expect(await lateCode { try await b.choose(.never, mara, count: 1) } == .conflict)
    let answer = try await b.sealer.handle(.vaultKeys, .object(["item": .string(b.item)]))
    #expect(
      try fromJSON(VaultKeysResult.self, answer).chosen == VaultHeld(choice: .ask, count: 2))
    // Nor does a clock that is set back after a day bring a used signature back (H3).
    try b.state.change { $0.used = [:] }
    #expect(await lateCode { try await b.choose(.always, mara, second, envelope: e) } == .conflict)
  }

  @Test func theNumberIsPartOfWhatWasSigned() async throws {
    let (b, e) = try await ready()
    let wrap = try b.owner.hostWrap(of: e, for: b.hostPub)
    let signed = try b.sign(b.choiceBody(.always, mara, wrap: wrap, count: 1))
    #expect(
      await lateCode { try await b.choose(.always, mara, signed, envelope: e, count: 2) }
        == .approvalMismatch)
  }

  @Test func aPlaceIsWrittenInOneWay() async throws {
    let (b, e) = try await ready()
    let wrap = try b.owner.hostWrap(of: e, for: b.hostPub)
    for origin in ["https://Shop.example", "http://shop.example", "https://bücher.example"] {
      let scope = VaultScope(
        places: [.site(.init(origin: origin))], everyBot: false, bots: ["mara"])
      let signed = try b.sign(b.choiceBody(.always, scope, wrap: wrap))
      #expect(
        await lateCode { try await b.choose(.always, scope, signed, envelope: e) }
          == .invalidArgument, "\(origin)")
    }
  }

  @Test func aStateFromBeforeTheNumbersIsRead() throws {
    let old = try JSONDecoder().decode(
      HelperState.VaultChosen.self, from: Data(#"{"choice":"always"}"#.utf8))
    #expect(old == .init(choice: .always, count: 0))
  }
}
