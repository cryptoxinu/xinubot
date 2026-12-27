import CryptoKit
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

@testable import HelperCore

extension OwnerBench {
  fileprivate func rekeyBody(_ to: OwnerKey, nonce: String = "n-rekey", epoch: Int = 7)
    -> OwnerVaultRekey
  {
    .init(
      expiresAt: later, epoch: epoch, deviceId: phone.id, nonce: nonce, ownerPub: to.pub,
      wraps: [.init(deviceId: phone.id, vaultPub: "", wrap: "", proof: "")], items: 0,
      former: owner.pub, digest: "")
  }
  fileprivate func rekey(_ owner: OwnerSigned) async throws -> VaultKeysResult {
    try await call(.vaultRekey, VaultSetupParams(owner: owner))
  }
  fileprivate func said(_ asks: [VaultWord] = [], nonce: String = "n") async throws -> VaultSaid {
    let answer: VaultKeysResult = try await call(
      .vaultKeys, VaultKeysParams(nonce: nonce, asks: asks))
    let word = try #require(answer.said)
    #expect(verifySignature(word.body, word.signature, pub(signer)))
    return try parseCanonical(word.body, as: VaultSaid.self, whole: true)
  }
  /// The paper key, its public half stored as at the making of it, and the owner's key as it opens it.
  fileprivate func paper() throws -> (key: P256.KeyAgreement.PrivateKey, kept: VaultPaperResult) {
    let key = P256.KeyAgreement.PrivateKey()
    let point = base64url(key.publicKey.x963Representation)
    try vault.write(VaultSealer.recoveryName, Data(point.utf8))
    return (key, .init(ownerPub: owner.pub, wrap: try owner.wrapped(for: point)))
  }
  fileprivate func letIn(_ ask: VaultWord, _ kept: VaultPaperResult) async throws
    -> VaultLetInResult
  {
    try await call(
      .vaultLetIn, VaultLetInParams(ask: ask, ownerPub: kept.ownerPub!, wrap: kept.wrap!))
  }
}

private func pub(_ signer: SoftwareHostSigner) -> String {
  // A test key always has one.
  (try? signer.publicKey()).map { base64url($0.x963Representation) } ?? ""
}
private func pub(_ key: P256.KeyAgreement.PrivateKey) -> String {
  base64url(key.publicKey.x963Representation)
}

@Suite("rekey") struct RekeyTests {
  @Test func anotherKeyComesOnlySignedAndOnce() async throws {
    let b = try OwnerBench()
    try await b.setUp(b.sign(b.setupBody()))
    let next = OwnerKey()
    let forged = try b.sign(b.rekeyBody(next), by: .init())
    #expect(await lateCode { try await b.rekey(forged) } == .badSignature)
    let old = try b.sign(b.rekeyBody(next, epoch: 6))
    #expect(await lateCode { try await b.rekey(old) } == .staleEpoch)
    // The signature that set the vault up changes no key, and the other way round.
    let setup = try b.sign(b.setupBody(next.pub, nonce: "n-3"))
    #expect(await lateCode { try await b.rekey(setup) } == .approvalMismatch)
    #expect(try await b.said().ownerPub == b.owner.pub)

    let signed = try b.sign(b.rekeyBody(next))
    #expect(try await b.rekey(signed).ownerPub == next.pub)
    // The answer was lost, so the daemon asks again.
    #expect(try await b.rekey(signed).ownerPub == next.pub)
    // From now on what comes in is sealed for the new key alone.
    let e = try #require(try await b.seal(for: next.pub).envelope)
    #expect(try next.open(e).first?.value.text() == "made-Up-9")
    #expect(throws: VaultBroken.self) { try b.owner.open(e) }

    // The key before does not come back with the signature that took it away, nor with a used one.
    let third = OwnerKey()
    _ = try await b.rekey(try b.sign(b.rekeyBody(third, nonce: "n-4")))
    #expect(await lateCode { try await b.rekey(signed) } == .conflict)
    #expect(try await b.said().ownerPub == third.pub)
  }

  /// Words that nobody has read say so in what is bound, and the lock says it too, or no new one could be made for them.
  @Test(arguments: [false, true]) func eachVersionGetsANewLock(held: Bool) async throws {
    let b = try OwnerBench()
    try await b.setUp(b.sign(b.setupBody()))
    var e = try #require(try await b.seal(held: held).envelope)
    #expect((e.held == true) == held)
    var lock = VaultLock(
      installation: e.installation, item: e.item, version: e.version, space: e.space, kind: e.kind,
      title: e.title, fields: e.fields, held: e.held, owner: try #require(e.owner))
    let next = OwnerKey()
    e.owner = try b.owner.relock(lock, for: next).owner
    #expect(try next.open(e).first?.value.text() == "made-Up-9")
    lock.held = held ? nil : true
    #expect(throws: VaultBroken.self) { try b.owner.relock(lock, for: next) }
  }

  @Test func aNewMacTakesTheKeyThoughItNeverHadTheFormerOne() async throws {
    let b = try OwnerBench()
    let next = OwnerKey()
    #expect(try await b.rekey(try b.sign(b.rekeyBody(next))).ownerPub == next.pub)
  }
}

@Suite("keys.said") struct SaidTests {
  @Test func theHalvesAreSignedForTheOneThatAsked() async throws {
    let b = try OwnerBench()
    let first = try await b.said(nonce: "one")
    #expect(first.nonce == "one" && first.ownerPub == nil && first.recoveryPub == nil)
    #expect(first.hostPub == (try b.hostPub) && first.devices.isEmpty)
    try await b.setUp(b.sign(b.setupBody()))
    let paper = try b.paper()
    let second = try await b.said()
    #expect(second.ownerPub == b.owner.pub && second.recoveryPub == pub(paper.key))
    let plain: VaultKeysResult = try await b.call(.vaultKeys, VaultKeysParams())
    #expect(plain.said == nil)
  }

  @Test func onlyADeviceThatIsKnownHereIsNamed() async throws {
    let b = try OwnerBench()
    let (other, stranger) = (TestDevice("B"), TestDevice("C"))
    try b.state.change { state in
      state.devices[other.id] = .init(name: "b", kind: "phone", signPub: other.signPub)
    }
    let key = pub(P256.KeyAgreement.PrivateKey())
    let good = try b.ask(vaultPub: key)
    // It cannot approve; it is not known; the daemon signed for it; from before a restore; no key.
    let bad = [
      try b.ask(other, vaultPub: key), try b.ask(stranger, vaultPub: key),
      try b.ask(vaultPub: key, by: .init()), try b.ask(vaultPub: key, epoch: 6),
      try b.ask(vaultPub: "AAAA"), VaultWord(body: good.body + " ", signature: good.signature),
    ]
    #expect(
      try await b.said(bad + [good]).devices == [.init(deviceId: b.phone.id, vaultPub: key)])
    // The owner is still asked whether it is theirs (R-541).
    try b.state.change { $0.devices[b.phone.id]?.asked = true }
    #expect(try await b.said([good]).devices.isEmpty)
    try b.state.change { $0.devices[b.phone.id]?.asked = nil }
    try b.state.change { $0.devices[b.phone.id]?.revoked = true }
    #expect(try await b.said([good]).devices.isEmpty)
  }

  @Test func withoutAKeyOfItsOwnItSaysNothing() async throws {
    let b = try OwnerBench()
    let bare = VaultSealer(host: b.host, vault: b.vault, state: b.state, clock: b.clock)
    let params = try jsonValue(VaultKeysParams(nonce: "n"))
    #expect(await lateCode { try await bare.handle(.vaultKeys, params) } == .unsupported)
  }
}

@Suite("restore.paper_only") struct PaperTests {
  /// A new Mac: the paper was typed, one phone is paired, and it asks.
  @Test func thePaperLetsOneDeviceIn() async throws {
    let b = try OwnerBench()
    let paper = try b.paper()
    let phone = P256.KeyAgreement.PrivateKey()
    let ask = try b.ask(vaultPub: pub(phone))
    #expect(await lateCode { try await b.letIn(ask, paper.kept) } == .needsDevice)
    b.sealer.hold(paper.key)
    let stranger = try b.ask(TestDevice("C"), vaultPub: pub(phone))
    #expect(await lateCode { try await b.letIn(stranger, paper.kept) } == .badSignature)

    let given = try await b.letIn(ask, paper.kept)
    #expect(given.ownerPub == b.owner.pub && given.let.deviceId == b.phone.id)
    let owner = try OwnerKey(given.let.wrap, for: given.ownerPub, with: phone)
    #expect(owner.proof(of: b.phone.id, pub(phone)) == given.let.proof)
    #expect(try await b.said().ownerPub == b.owner.pub)
    // The answer was lost. Nobody else gets in, and the key is no longer here.
    #expect(try await b.letIn(ask, paper.kept) == given)
    #expect(b.sealer.paper.key == nil)
    let second = try b.ask(vaultPub: pub(P256.KeyAgreement.PrivateKey()))
    #expect(await lateCode { try await b.letIn(second, paper.kept) } == .needsDevice)
  }

  @Test func itIsGoneAfterThirtyMinutes() async throws {
    let b = try OwnerBench()
    let paper = try b.paper()
    let ask = try b.ask(vaultPub: pub(P256.KeyAgreement.PrivateKey()))
    b.sealer.hold(paper.key)
    await until { b.clock.waits(VaultPaper.patience) }
    b.clock.advance(VaultPaper.patience - 1)
    #expect(b.sealer.paper.key != nil)
    b.clock.advance(1)
    #expect(b.sealer.paper.key == nil)
    #expect(await lateCode { try await b.letIn(ask, paper.kept) } == .needsDevice)
    // Put away by the owner, and by another start of the Mac.
    b.sealer.hold(paper.key)
    b.sealer.hold(nil)
    #expect(b.sealer.paper.key == nil)
    b.sealer.hold(paper.key)
    b.clock.restart()
    #expect(b.sealer.paper.key == nil)
  }

  @Test func anotherPaperAndAnotherKeyOfTheOwnerOpenNothing() async throws {
    let b = try OwnerBench()
    let paper = try b.paper()
    let ask = try b.ask(vaultPub: pub(P256.KeyAgreement.PrivateKey()))
    b.sealer.hold(.init())
    #expect(await lateCode { try await b.letIn(ask, paper.kept) } == .vaultUnavailable)
    #expect(try b.vault.read(VaultSealer.ownerName) == nil)
    // This Mac has the owner's key from a device, so the daemon cannot bring another one.
    try await b.setUp(b.sign(b.setupBody()))
    let foreign = OwnerKey()
    let kept = VaultPaperResult(
      ownerPub: foreign.pub, wrap: try foreign.wrapped(for: pub(paper.key)))
    b.sealer.hold(paper.key)
    #expect(await lateCode { try await b.letIn(ask, kept) } == .conflict)
    #expect(try await b.said().ownerPub == b.owner.pub)
  }

  /// What came in before anybody had set the vault up is sealed for the Mac and for the paper.
  @Test func thePaperOpensOnAnotherMacWhatNoDeviceHadYet() async throws {
    let (old, new) = (try OwnerBench(), try OwnerBench())
    let paper = try old.paper()
    let sealed = try await old.seal()
    let e = try #require(sealed.envelope)
    #expect(e.owner == nil && e.recovery != nil)

    try await new.setUp(new.sign(new.setupBody()))
    let one = VaultSettleItem(envelope: e, hostWrap: sealed.hostWrap!, said: [sealed.said])
    let settle = { () async throws -> VaultSettled in
      let answer: VaultSettleResult = try await new.call(
        .vaultSettle, VaultSettleParams(items: [one]))
      return try #require(answer.items.first)
    }
    #expect(try await settle().envelope == nil)
    new.sealer.hold(paper.key)
    let back = try #require(try await settle().envelope)
    #expect(back.recovery == nil && back.installation == e.installation)
    #expect(try new.owner.open(back).first?.value.text() == "made-Up-9")
    // Sealed for its owner, an item needs the paper no more.
    #expect(try await new.seal().envelope?.recovery == nil)
  }

  @Test func theDrillOpensTheVaultWithTheTypedKey() async throws {
    let b = try OwnerBench()
    let paper = try b.paper()
    #expect(code { try b.sealer.opens(paper.kept) } == .needsDevice)
    b.sealer.hold(paper.key)
    try b.sealer.opens(paper.kept)
    // Before the set-up there is nothing to open. After it, one that has no way in for the paper is told.
    try b.sealer.opens(.init())
    #expect(code { try b.sealer.opens(.init(ownerPub: b.owner.pub)) } == .needsDevice)
    b.sealer.hold(.init())
    #expect(throws: VaultBroken.self) { try b.sealer.opens(paper.kept) }
  }
}

@Suite("restore.other_mac") struct OtherMacTests {
  /// An item of the Mac before goes on "Always" here by the signature alone, and back.
  @Test func anItemOfTheMacBeforeCanBeOnAlwaysHere() async throws {
    let (old, new) = (try OwnerBench(), try OwnerBench())
    try await old.setUp(old.sign(old.setupBody()))
    let e = try #require(try await old.seal().envelope)
    let scope = VaultScope(places: [], everyBot: false, bots: ["mara"])
    // The new Mac holds the same key of the owner, as the phone gave it.
    try await new.setUp(new.sign(new.setupBody(old.owner.pub)))
    let wrap = try old.owner.hostWrap(of: e, for: try new.hostPub)
    let signed = try new.sign(new.choiceBody(.always, scope, wrap: wrap))
    let answer = try await new.choose(.always, scope, signed, envelope: e)
    let host = try #require(answer.hostWrap)
    #expect(new.opens(e, host) == "made-Up-9" && old.opens(e, host) == nil)
    let back = try await new.choose(
      .ask, .init(places: [], everyBot: false, bots: []),
      open: [.init(envelope: e, hostWrap: host, said: [])])
    let again = try #require(back.items.first?.envelope)
    #expect(again.installation == e.installation && new.opens(again, host) == nil)
    #expect(try old.owner.open(again).first?.value.text() == "made-Up-9")
  }
}
