import CryptoKit
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

@testable import HelperCore

private func itemId(_ n: Int) -> String { "itm_" + String(format: "%026d", n) }

/// The helper with a vault, and a daemon that keeps what it is answered.
private struct Bench {
  let host = SoftwareHostKey()
  let vault = MemoryVault()
  let clock = TestClock()
  let owner = P256.KeyAgreement.PrivateKey()
  let sealer: VaultSealer
  let state: StateBox
  init() throws {
    state = try StateBox(storage: MemoryStorage())
    sealer = VaultSealer(host: host, vault: vault, state: state, clock: clock)
  }

  func setUp() throws {
    try vault.write(VaultSealer.ownerName, owner.publicKey.x963Representation)
  }
  func seal(
    _ fields: [(String, String)], item: Int = 1, kind: String = "login", said: [String] = ["a / b"],
    known: [VaultKnown] = [], space: String = "personal", title: String? = nil,
    held: Bool = false, elsewhere: [[String]] = [], by other: VaultSealer? = nil
  ) async throws -> VaultSealed {
    let list = fields.map { name, value in
      JSONValue.object([
        "name": .string(name), "secret": .bool(!["site", "user"].contains(name)),
        "value": .string(value), "ending": .bool(name == "number"),
      ])
    }
    var one: JSONObject = [
      "item": .string(itemId(item)), "kind": .string(kind), "fields": .array(list),
      "said": .array(said.map { .string($0) }), "known": try jsonValue(known),
      "held": .bool(held),
      "elsewhere": .array(elsewhere.map { .array($0.map { .string($0) }) }),
    ]
    one["title"] = title.map { .string($0) }
    let answer = try await (other ?? sealer).handle(
      .vaultSeal,
      .object([
        "op": .string("op-1"), "space": .string(space), "items": .array([.object(one)]),
        "ownerPub": .string(base64url(owner.publicKey.x963Representation)),
      ]))
    return try #require(try fromJSON(VaultSealResult.self, answer).items.first)
  }
  func known(_ s: VaultSealed, named: Bool = true, newest: Int? = nil) throws -> VaultKnown {
    VaultKnown(
      envelope: try #require(s.envelope), hostWrap: s.hostWrap, newest: newest ?? s.version,
      named: named)
  }
  func values(_ s: VaultSealed) throws -> [String: String] {
    let e = try #require(s.envelope)
    return try values(
      e, try VaultBox.unwrap(try #require(s.hostWrap), with: host, VaultBox.header(e)))
  }
  func values(_ e: VaultEnvelope, _ key: SymmetricKey) throws -> [String: String] {
    Dictionary(
      uniqueKeysWithValues: try VaultBox.open(e, key).map { ($0.name, try $0.value.text()) })
  }
  /// As a device of the owner does it.
  func ownerKey(_ e: VaultEnvelope) throws -> SymmetricKey {
    let wrap = try #require(e.owner)
    var recipient = try HPKE.Recipient(
      privateKey: owner, ciphersuite: .P256_SHA256_AES_GCM_256, info: VaultBox.wrapInfo,
      encapsulatedKey: try #require(bytes(ofBase64url: wrap.encapsulated)))
    return SymmetricKey(
      data: try recipient.open(
        try #require(bytes(ofBase64url: wrap.sealed)), authenticating: VaultBox.header(e)))
  }
  func putBack(
    _ e: VaultEnvelope, _ said: String, op: String = "op-9", by wrap: VaultWrap? = nil
  ) async throws -> [String] {
    var params: JSONObject = [
      "op": .string(op), "envelope": try jsonValue(e), "said": .string(said),
    ]
    if let wrap { params["hostWrap"] = try jsonValue(wrap) }
    let answer = try await sealer.handle(.vaultPutBack, .object(params))
    return try fromJSON(VaultPutBackResult.self, answer).said
  }
}

/// A store that is full.
private struct ReadOnlyVault: SecretVault {
  let inner: MemoryVault
  func read(_ name: String) throws -> Data? { try inner.read(name) }
  func write(_ name: String, _ value: Data) throws { throw HelperFailure(.toolFailed, "no room") }
  func delete(_ name: String) throws { throw HelperFailure(.toolFailed, "no room") }
  func list() throws -> [StoredSecret] { try inner.list() }
}

private let login = [("site", "shop.example"), ("user", "sam"), ("password", "made-Up-9")]

@Suite("vault.seal") struct VaultSealTests {
  @Test func aNewItemOpensWithTheKeyOfThisMacAlone() async throws {
    let b = try Bench()
    let s = try await b.seal(login)
    #expect(s.how == .new && s.version == 1 && s.item == itemId(1))
    #expect(try b.values(s) == ["site": "shop.example", "user": "sam", "password": "made-Up-9"])
    let e = try #require(s.envelope)
    #expect(e.owner == nil)
    #expect(throws: VaultBroken.self) {
      try VaultBox.unwrap(s.hostWrap!, with: SoftwareHostKey(), VaultBox.header(e))
    }
    let text = String(decoding: try JSONEncoder().encode(s), as: UTF8.self)
    #expect(!text.contains("made-Up-9"))
  }

  @Test func everythingBesideTheValueIsBound() async throws {
    let b = try Bench()
    let s = try await b.seal(login)
    let e = try #require(s.envelope)
    let key = try VaultBox.unwrap(s.hostWrap!, with: b.host, VaultBox.header(e))
    var others = [e, e, e, e, e, e, e]
    others[0].item = itemId(2)
    others[1].version = 2
    others[2].space = "work"
    others[3].kind = .note
    others[4].fields[2].name = "user name"
    others[5].fields[2].secret = false
    others[6].installation = base64url(Data(repeating: 7, count: 16))
    for other in others {
      #expect(throws: VaultBroken.self) { try VaultBox.open(other, key) }
      #expect(throws: VaultBroken.self) {
        try VaultBox.unwrap(s.hostWrap!, with: b.host, VaultBox.header(other))
      }
      #expect(throws: VaultBroken.self) {
        try VaultBox.openSaid(s.said, key, VaultBox.header(other))
      }
    }
  }

  @Test func theNameIsBoundAndALaterVersionKeepsIt() async throws {
    let b = try Bench()
    let first = try await b.seal(login, title: "Harbour Cinema")
    var e = try #require(first.envelope)
    #expect(e.title == "Harbour Cinema")
    let new = [("site", "shop.example"), ("user", "sam"), ("password", "made-Up-10")]
    let second = try await b.seal(new, known: [b.known(first)], title: "Login")
    #expect(second.how == .version && second.envelope?.title == "Harbour Cinema")
    try b.setUp()
    let settled = try await b.sealer.handle(
      .vaultSettle,
      try jsonValue(
        VaultSettleParams(items: [
          .init(envelope: e, hostWrap: #require(first.hostWrap), said: [])
        ])))
    let sealed = try fromJSON(VaultSettleResult.self, settled).items.first?.envelope
    #expect(sealed?.title == "Harbour Cinema")
    // Another name on the same seal does not open.
    e.title = "Lantern Library"
    #expect(throws: VaultBroken()) {
      try VaultBox.unwrap(first.hostWrap!, with: b.host, VaultBox.header(e))
    }
  }

  @Test func onlyALongNumberShowsItsEnd() async throws {
    let b = try Bench()
    let long = try await b.seal([("number", "4111111111111111")], kind: "card")
    #expect(long.ending == "1111")
    let short = try await b.seal([("number", "4471820")], kind: "membership")
    #expect(short.ending == nil)
    #expect(try await b.seal(login).ending == nil)
  }

  @Test func theSameAgainMakesNoVersion() async throws {
    let b = try Bench()
    let first = try await b.seal(login)
    let again = try await b.seal(login, item: 2, said: ["again"], known: [b.known(first)])
    #expect(again.how == .same && again.item == first.item && again.version == 1)
    #expect(again.envelope == nil && again.hostWrap == nil)
    #expect(try await b.putBack(first.envelope!, again.said) == ["again"])
  }

  @Test func anotherValueIsANewVersionAndLeavesTheRestAlone() async throws {
    let b = try Bench()
    let first = try await b.seal(login + [("seed", "JBSWY3DP")])
    let new = [("site", "shop.example"), ("user", "sam"), ("password", "made-Up-10")]
    let second = try await b.seal(new, item: 2, known: [b.known(first, newest: 4)])
    #expect(second.how == .version && second.item == first.item && second.version == 5)
    #expect(try b.values(second)["password"] == "made-Up-10")
    #expect(try b.values(second)["seed"] == "JBSWY3DP")
  }

  @Test func aNumberThatOnlyEndsAlikeIsAnotherItem() async throws {
    let b = try Bench()
    let first = try await b.seal([("number", "4111111111111111")], kind: "card")
    let other = try await b.seal(
      [("number", "4000000000001111")], item: 2, kind: "card", known: [b.known(first, named: false)]
    )
    #expect(other.how == .new && other.item == itemId(2))
    let more = try await b.seal(
      [("number", "4111111111111111"), ("code", "123")], item: 3, kind: "card",
      known: [b.known(first, named: false)])
    #expect(more.how == .version && more.item == first.item)
    #expect(try b.values(more) == ["number": "4111111111111111", "code": "123"])
  }

  @Test func whoGuessesLearnsNothingAfterTwentyTries() async throws {
    let b = try Bench()
    let pin = try await b.seal([("code", "4471")], kind: "code")
    let known = [try b.known(pin, named: false)]
    for n in 0..<20 {
      let wrong = try await b.seal([("code", "90\(10 + n)")], item: 2, kind: "code", known: known)
      #expect(wrong.how == .new)
    }
    // The right one gets the answer of a value that was never seen, and so does a named item.
    let right = try await b.seal([("code", "4471")], item: 3, kind: "code", known: known)
    #expect(right.how == .new && right.item == itemId(3))
    let named = try await b.seal(
      [("code", "4471")], item: 3, kind: "code", known: [try b.known(pin)])
    #expect(named.how == .version && named.version == 2)
    // Another item has its own count, and after an hour this one is compared again.
    let other = try await b.seal([("code", "5582")], item: 4, kind: "code")
    #expect(
      try await b.seal([("code", "5582")], item: 5, kind: "code", known: [try b.known(other)]).how
        == .same)
    b.clock.advance(3601)
    #expect(
      try await b.seal([("code", "4471")], item: 6, kind: "code", known: known).how == .same)
  }

  @Test func aNewStartGivesNoNewGuesses() async throws {
    let b = try Bench()
    let pin = try await b.seal([("code", "4471")], kind: "code")
    let known = [try b.known(pin, named: false)]
    func guess(_ code: String, by sealer: VaultSealer) async throws -> VaultSealed.How {
      try await b.seal([("code", code)], item: 2, kind: "code", known: known, by: sealer).how
    }
    for n in 0..<VaultGuesses.most {
      let fresh = VaultSealer(host: b.host, vault: b.vault, state: b.state, clock: b.clock)
      #expect(try await guess("90\(10 + n)", by: fresh) == .new)
    }
    let last = VaultSealer(host: b.host, vault: b.vault, state: b.state, clock: b.clock)
    #expect(try await guess("4471", by: last) == .new)
    // What is kept names the item and no value, and after an hour it is compared again.
    let kept = String(
      decoding: try #require(try b.vault.read(VaultGuesses.storeName)), as: UTF8.self)
    #expect(kept.contains(itemId(1)) && !kept.contains("4471"))
    b.clock.advance(3601)
    let later = VaultSealer(host: b.host, vault: b.vault, state: b.state, clock: b.clock)
    #expect(try await guess("4471", by: later) == .same)
  }

  @Test func neitherAClockSetForwardNorANewStartOfTheMacGivesNewGuesses() async throws {
    let b = try Bench()
    let pin = try await b.seal([("code", "4471")], kind: "code")
    let known = [try b.known(pin, named: false)]
    func guess(_ code: String) async throws -> VaultSealed.How {
      let fresh = VaultSealer(host: b.host, vault: b.vault, state: b.state, clock: b.clock)
      return try await b.seal([("code", code)], item: 2, kind: "code", known: known, by: fresh).how
    }
    for n in 0..<VaultGuesses.most { #expect(try await guess("90\(10 + n)") == .new) }
    b.clock.set(forward: 7200)
    #expect(try await guess("4471") == .new)
    // What passed before the start is not known, so the hour begins with it.
    b.clock.restart(secondsAgo: 60)
    #expect(try await guess("4471") == .new)
    b.clock.advance(3500)
    #expect(try await guess("4471") == .new)
    b.clock.advance(41)
    #expect(try await guess("4471") == .same)
  }

  @Test func theClockOfTheMacNamesItsStartAndRunsOn() {
    let clock = SystemClock()
    let (one, two) = (clock.sinceStart(), clock.sinceStart())
    #expect(
      one.start == two.start && !one.start.isEmpty && two.seconds >= one.seconds && one.seconds > 0)
  }

  @Test func whatCannotBeCountedIsNotAnswered() async throws {
    let b = try Bench()
    let pin = try await b.seal([("code", "4471")], kind: "code")
    let known = [try b.known(pin, named: false)]
    let refusing = VaultSealer(
      host: b.host, vault: ReadOnlyVault(inner: b.vault), state: b.state, clock: b.clock)
    await #expect(throws: HelperFailure.self) {
      try await b.seal([("code", "4471")], item: 2, kind: "code", known: known, by: refusing)
    }
  }

  @Test func anEnvelopeOfAnotherVaultIsNotTakenIn() async throws {
    let (one, other) = (try Bench(), try Bench())
    let theirs = try await other.seal(login)
    let mine = try await one.seal(login)
    #expect(theirs.envelope!.installation != mine.envelope!.installation)
    // The name stays the same after a start, and it is no secret that others may read or replace.
    let again = VaultSealer(host: one.host, vault: one.vault, state: one.state, clock: one.clock)
    #expect(try again.ownInstallation() == mine.envelope!.installation)
    let next = try await one.seal(login, item: 2, known: [try other.known(theirs)])
    #expect(next.how == .new && next.item == itemId(2))
    try one.setUp()
    let params = VaultSettleParams(items: [
      .init(envelope: theirs.envelope!, hostWrap: theirs.hostWrap!, said: [])
    ])
    let settled = try fromJSON(
      VaultSettleResult.self, try await one.sealer.handle(.vaultSettle, try jsonValue(params)))
    #expect(settled.items.map(\.item) == [itemId(1)] && settled.items[0].envelope == nil)
  }

  @Test func whatThisMacCannotOpenGetsAPendingVersion() async throws {
    let b = try Bench()
    try b.setUp()
    let first = try await b.seal(login)
    #expect(first.hostWrap == nil)
    #expect(try b.values(first.envelope!, b.ownerKey(first.envelope!))["password"] == "made-Up-9")
    let again = try await b.seal(login, item: 2, known: [b.known(first)])
    #expect(again.how == .pending && again.version == 2 && again.hostWrap == nil)
    #expect(try b.values(again.envelope!, b.ownerKey(again.envelope!))["password"] == "made-Up-9")
  }

  @Test func anItemOnAlwaysKeepsTheWayInForThisMac() async throws {
    let b = try Bench()
    try b.setUp()
    let first = try await b.seal(login)
    try b.state.change { $0.vaultChosen = [first.item: .init(choice: .always)] }
    let e = first.envelope!
    let known = VaultKnown(
      envelope: e,
      hostWrap: try VaultBox.wrap(
        b.ownerKey(e), to: b.host.publicKey(), VaultBox.header(e)), newest: 1, named: true)
    let new = [("site", "shop.example"), ("user", "sam"), ("password", "made-Up-10")]
    let second = try await b.seal(new, known: [known])
    #expect(second.how == .version && second.hostWrap != nil && second.envelope?.owner != nil)
    // The wrap alone does not say so: it can come from an old copy of the database.
    try b.state.change { $0.vaultChosen = nil }
    #expect(try await b.seal(new, known: [known]).hostWrap == nil)
  }

  @Test func aDamagedItemKeepsNothingFromBeingSaved() async throws {
    let b = try Bench()
    var known = try b.known(try await b.seal(login))
    known.envelope.sealed = base64url(Data(repeating: 7, count: 80))
    #expect(try await b.seal(login, item: 2, known: [known]).how == .new)
  }

  @Test func aFieldHasALimitAndAnItemHasFields() async throws {
    let b = try Bench()
    let most = String(repeating: "x", count: 65_536)
    #expect(try await b.seal([("text", most)], kind: "note").how == .new)
    #expect(
      await lateCode { try await b.seal([("text", most + "x")], kind: "note") } == .invalidArgument)
    #expect(await lateCode { try await b.seal([]) } == .invalidArgument)
    #expect(await lateCode { try await b.seal([("a", "1"), ("a", "2")]) } == .invalidArgument)
  }
}

@Suite("vault.undo") struct VaultUndoTests {
  @Test func theOwnersWordsComeBackOnceForTenMinutes() async throws {
    let b = try Bench()
    let words = "sam / made-Up-9 \u{1F511}\r\n"
    let s = try await b.seal(login, said: [words, "made-Up-9"])
    let e = s.envelope!
    #expect(try await b.putBack(e, s.said) == [words, "made-Up-9"])
    // The same operation, when its answer was lost; another one is too late.
    #expect(try await b.putBack(e, s.said) == [words, "made-Up-9"])
    #expect(await lateCode { try await b.putBack(e, s.said, op: "op-10") } == .needsDevice)

    let other = try await b.seal(login, item: 2)
    b.clock.advance(599)
    #expect(try await b.putBack(other.envelope!, other.said).count == 1)
    b.clock.advance(1)
    #expect(await lateCode { try await b.putBack(other.envelope!, other.said) } == .needsDevice)
    #expect(b.sealer.undo.count == 0)
  }

  /// "Held back": the owner always gets back what turned out harmless, also once the vault is set up.
  @Test func wordsThatNobodyReadComeBackAtAnyTime() async throws {
    let b = try Bench()
    try b.setUp()
    let held = try await b.seal(
      [("text", "lunch at three")], kind: "note", said: ["lunch at three"], held: true)
    let e = try #require(held.envelope)
    #expect(e.held == true && e.owner != nil)
    b.clock.advance(VaultUndo.seconds * 100)
    #expect(try await b.putBack(e, held.said, by: held.hostWrap) == ["lunch at three"])
    #expect(try await b.putBack(e, held.said, op: "op-10", by: held.hostWrap) == ["lunch at three"])

    // The word for it is bound, so nobody makes a kept value one of these.
    var other = e
    other.held = nil
    await #expect(throws: HelperFailure.self) {
      try await b.putBack(other, held.said, by: held.hostWrap)
    }
    let b2 = try Bench()
    let kept = try await b2.seal(login)
    var opened = try #require(kept.envelope)
    #expect(opened.held == nil)
    b2.clock.advance(VaultUndo.seconds + 1)
    await #expect(throws: HelperFailure.self) {
      try await b2.putBack(opened, kept.said, by: kept.hostWrap)
    }
    opened.held = true
    await #expect(throws: HelperFailure.self) {
      try await b2.putBack(opened, kept.said, by: kept.hostWrap)
    }
  }

  /// They were held before the vault was set up. From then on the owner opens them too, and Undo still has no limit.
  @Test func whatNobodyReadIsSealedForTheOwnerAndStaysOpenHere() async throws {
    let b = try Bench()
    let held = try await b.seal(
      [("text", "lunch at three")], kind: "note", said: ["lunch at three"], held: true)
    let read = try await b.seal(login, item: 2)
    try b.setUp()
    let params = VaultSettleParams(
      items: try [held, read].map {
        .init(
          envelope: try #require($0.envelope), hostWrap: try #require($0.hostWrap), said: [$0.said])
      })
    let items = try fromJSON(
      VaultSettleResult.self, try await b.sealer.handle(.vaultSettle, try jsonValue(params))
    ).items
    #expect(items.map { $0.hostWrap != nil } == [true, false])
    let e = try #require(items[0].envelope)
    #expect(e.held == true)
    #expect(try b.values(e, b.ownerKey(e)) == ["text": "lunch at three"])
    b.clock.advance(VaultUndo.seconds * 100)
    let said = try #require(items[0].said)[0]
    #expect(try await b.putBack(e, said, by: items[0].hostWrap) == ["lunch at three"])
    // The way in from before opens nothing of it any more.
    #expect(await lateCode { try await b.putBack(e, said, by: held.hostWrap) } == .vaultUnavailable)
  }

  @Test func theWordsOfEachOtherMessageComeBackForThatOne() async throws {
    let b = try Bench()
    let s = try await b.seal(login, elsewhere: [["made-Up-9"], ["Made Up 9", "made-Up-9"]])
    let e = try #require(s.envelope)
    let elsewhere = try #require(s.elsewhere)
    #expect(try await b.putBack(e, elsewhere[1]) == ["Made Up 9", "made-Up-9"])
    #expect(try await b.putBack(e, elsewhere[0]) == ["made-Up-9"])
    let again = try await b.seal(login, known: [try b.known(s)], elsewhere: [["9"]])
    #expect(again.how == .same && again.elsewhere?.count == 1)
  }

  @Test func moreMessagesAreSealedUnderTheKeyOfTheVersion() async throws {
    let b = try Bench()
    let s = try await b.seal(login)
    let e = try #require(s.envelope)
    let more = { (version: Int, words: [String]) async throws -> [String] in
      let answer = try await b.sealer.handle(
        .vaultSealMore,
        .object([
          "item": .string(s.item), "version": .integer(Int64(version)),
          "elsewhere": .array(words.map { .array([.string($0)]) }),
        ]))
      return try fromJSON(VaultSealMoreResult.self, answer).elsewhere
    }
    // More often than an item is compared with a value.
    for n in 0..<30 {
      let sealed = try await more(e.version, ["made-Up-9 \(n)", "Made Up 9"])
      #expect(sealed.count == 2)
      #expect(try await b.putBack(e, sealed[0]) == ["made-Up-9 \(n)"])
    }
    #expect(await lateCode { try await more(e.version + 1, ["x"]) } == .needsDevice)
    b.clock.advance(600)
    #expect(await lateCode { try await more(e.version, ["x"]) } == .needsDevice)
  }

  @Test func theKeyIsGoneWithoutACall() async throws {
    let b = try Bench()
    _ = try await b.seal(login)
    let undo = b.sealer.undo
    await until { b.clock.sleepers == 1 }
    b.clock.advance(600)
    await until { undo.count == 0 }
  }

  @Test func forgetAndARestartEndIt() async throws {
    let b = try Bench()
    let s = try await b.seal(login)
    _ = try await b.sealer.handle(.vaultForget, .object(["item": .string(s.item)]))
    #expect(await lateCode { try await b.putBack(s.envelope!, s.said) } == .needsDevice)
    let t = try await b.seal(login)
    let fresh = VaultSealer(host: b.host, vault: b.vault, state: b.state, clock: b.clock)
    #expect(throws: HelperFailure.self) {
      try fresh.undo.open(t.said, of: t.envelope!, for: "op-9")
    }
  }
}

@Suite("vault.settle") struct VaultSettleTests {
  @Test func provisionalItemsAreSealedAgainForTheOwnerAlone() async throws {
    let b = try Bench()
    let s = try await b.seal(login)
    let params = JSONValue.object([
      "items": .array([
        .object([
          "envelope": try jsonValue(s.envelope!), "hostWrap": try jsonValue(s.hostWrap!),
          "said": .array([.string(s.said)]),
        ])
      ])
    ])
    #expect(await lateCode { try await b.sealer.handle(.vaultSettle, params) } == .needsDevice)
    try b.setUp()
    let settled = try #require(
      try fromJSON(VaultSettleResult.self, try await b.sealer.handle(.vaultSettle, params)).items
        .first)
    let e = try #require(settled.envelope)
    #expect(try b.values(e, b.ownerKey(e))["password"] == "made-Up-9")
    // The way in of this Mac opened the old key only.
    let old = try VaultBox.unwrap(s.hostWrap!, with: b.host, VaultBox.header(e))
    #expect(throws: VaultBroken.self) { try VaultBox.open(e, old) }
    // The 10 minutes go on.
    #expect(try await b.putBack(e, try #require(settled.said)[0]) == ["a / b"])
  }

  @Test func whatCannotBeOpenedKeepsNoOtherFromBeingSealed() async throws {
    let (b, other) = (try Bench(), try Bench())
    let good = [
      try await b.seal(login), try await b.seal([("code", "4471")], item: 4, kind: "code"),
    ]
    let foreign = try await other.seal(login, item: 2)
    var damaged = try await b.seal(login, item: 3)
    damaged.envelope?.sealed = try #require(good[0].envelope).sealed
    try b.setUp()
    let params = JSONValue.object([
      "items": .array(
        try [good[0], foreign, damaged, good[1]].map { s in
          .object([
            "envelope": try jsonValue(s.envelope!), "hostWrap": try jsonValue(s.hostWrap!),
            "said": .array([.string(s.said)]),
          ])
        })
    ])
    let items = try fromJSON(
      VaultSettleResult.self, try await b.sealer.handle(.vaultSettle, params)
    ).items
    #expect(items.map(\.item) == [1, 2, 3, 4].map(itemId))
    #expect(items.map { $0.envelope == nil } == [false, true, true, false])
    #expect(items.map { $0.said == nil } == [false, true, true, false])
    // A Mac that is locked can open none of them, and says that instead of "damaged".
    b.vault.isLocked.withLock { $0 = true }
    #expect(await lateCode { try await b.sealer.handle(.vaultSettle, params) } == .hostLocked)
  }

  @Test func aWrapWithAKeyOfAnotherLengthFailsAlone() async throws {
    let b = try Bench()
    let good = try await b.seal(login)
    try b.setUp()
    for bytes in [Data(), Data(count: 12), Data(count: 64), Data(count: 65), Data(count: 200)] {
      var wrap = try #require(good.hostWrap)
      wrap.encapsulated = base64url(bytes)
      let items = try [wrap, try #require(good.hostWrap)].map {
        JSONValue.object([
          "envelope": try jsonValue(good.envelope!), "hostWrap": try jsonValue($0),
          "said": .array([]),
        ])
      }
      let answer = try fromJSON(
        VaultSettleResult.self,
        try await b.sealer.handle(.vaultSettle, .object(["items": .array(items)])))
      #expect(answer.items.map { $0.envelope == nil } == [true, false])
      // Nor does it keep the owner from saving something else, when it is sent along as known.
      let known = VaultKnown(envelope: good.envelope!, hostWrap: wrap, newest: 1, named: false)
      #expect(try await b.seal(login, item: 2, known: [known]).how == .new)
    }
  }
}

@Suite("vault.channel") struct VaultChannelTests {
  @Test func itNeedsNoSwitchAndItsNamesAreNoSecretsOfOthers() async throws {
    let b = try Bench()
    let host = try TestHost(handlers: ["vault": b.sealer])
    let wire = Wire(host.service)
    try await wire.greet()
    let answer = try await wire.call("vault.forget", .object(["item": .string(itemId(1))]))
    #expect(answer.object("result")["ok"] == .bool(true))
    for name in ["vault.host", "vault.owner_pub", "vault.recovery_pub", "vault.guesses"] {
      try host.vault.write(name, Data("x".utf8))
      #expect(code { try host.secrets.get(name) } == .policyBlocked)
      #expect(code { try host.secrets.put(name, .string("y")) } == .policyBlocked)
      #expect(code { try host.secrets.store(name, "{}") } == .policyBlocked)
      #expect(code { try host.secrets.delete(name) } == .policyBlocked)
    }
    #expect(try host.secrets.list().isEmpty)
    await wire.close()
  }

  @Test(.enabled(if: SecureEnclave.isAvailable, "no Secure Enclave; runs on GitHub's Mac"))
  func theEnclaveKeyServesTheSameScheme() throws {
    let vault = MemoryVault()
    let header = VaultBox.header(
      installation: base64url(Data(repeating: 1, count: 16)), item: itemId(1), version: 1,
      space: "personal", kind: .note, title: nil, fields: [])
    let key = SymmetricKey(size: .bits256)
    let wrap = try VaultBox.wrap(key, to: EnclaveHostKey(vault: vault).publicKey(), header)
    // Another start of the helper finds the same key by its handle.
    let again = EnclaveHostKey(vault: vault)
    #expect(try VaultBox.unwrap(wrap, with: again, header) == key)
    #expect(throws: VaultBroken.self) {
      try VaultBox.unwrap(wrap, with: again, header + Data([0]))
    }
  }
}
