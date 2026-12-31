import CryptoKit
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

@testable import HelperCore

/// Every value here is made up.
private let password = "Heron#Mast 77/b"
/// The one of RFC 6238, with six digits.
private let seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
private let shop = VaultPlace.site(.init(origin: "https://shop.example"))
private let payload = "Sign in"
private let cardNumber = "4242424242424242"

/// A kept login, and what the daemon sends for one use of it.
private struct Uses {
  let b: OwnerBench
  let envelope: VaultEnvelope
  /// What the owner reads beside the button.
  var words = payload

  /// `isCard`: a card of the owner's instead of a login. Its number is one that no bank gives out.
  init(
    in host: (state: StateBox, clock: TestClock)? = nil, isCard: Bool = false, hasFile: Bool = false
  ) async throws {
    b = try OwnerBench(in: host)
    try await b.setUp(b.sign(b.setupBody()))
    func field(_ name: String, _ secret: Bool, _ value: String) -> JSONValue {
      .object(["name": .string(name), "secret": .bool(secret), "value": .string(value)])
    }
    var fields =
      isCard
      ? [
        field("number", true, cardNumber), field("code", true, "737"),
        field("pin", true, "4711"), field("expiry", false, "2031-04"),
      ]
      : [field("user", false, "sam"), field("password", true, password), field("seed", true, seed)]
    if hasFile { fields.append(field("file", true, "made up")) }
    let one: JSONObject = [
      "item": .string(b.item), "kind": .string(isCard ? "card" : "login"),
      "title": .string("Shop"), "fields": .array(fields),
    ]
    let answer = try await b.sealer.handle(
      .vaultSeal,
      .object([
        "op": .string("op-1"), "space": .string("personal"), "items": .array([.object(one)]),
        "ownerPub": .string(b.owner.pub),
      ]))
    envelope = try #require(try fromJSON(VaultSealResult.self, answer).items.first?.envelope)
  }

  func content(
    _ place: VaultPlace = shop, fields: [String] = ["user", "password"], bot: String = "sage",
    tool: (String, String) = ("sign_in", "sign_in"), payment: Payment? = nil
  ) throws -> ActionContent {
    let use = VaultUseTarget(
      item: b.item, version: 1, fields: fields, place: place, payment: payment)
    return ActionContent(
      tool: tool.0, operation: tool.1, bot: bot, space: "personal", machine: "host",
      binding: 1, target: try jsonValue(use).fields, payloadSha256: sha256Hex(words))
  }

  func offer(_ content: ActionContent) async throws -> VaultOffer {
    let answer: VaultOfferResult = try await b.call(
      .vaultOffer,
      VaultOfferParams(item: b.item, version: 1, digest: try actionDigest(content)))
    let word = answer.offer
    let hostSignPub = base64url(try b.signer.publicKey().x963Representation)
    #expect(verifySignature(word.body, word.signature, hostSignPub))
    return try parseCanonical(word.body, as: VaultOffer.self, whole: true)
  }

  func approval(_ content: ActionContent, nonce: String = "n-yes") throws -> SignedAuthority {
    let body = ApprovalBody(
      actionId: "act_1", digest: try actionDigest(content), decision: .once, expiresAt: b.later,
      epoch: 7, policyVersion: 1, deviceId: b.phone.id, nonce: nonce)
    let signed = try b.sign(body)
    return .init(
      kind: .approval, body: signed.body, keyId: signed.keyId, signature: signed.signature)
  }

  func params(
    _ content: ActionContent, authority: SignedAuthority? = nil, wrap: VaultWrap? = nil,
    hostWrap: VaultWrap? = nil, origin: VaultReleaseParams.Origin = .owner, root: String = "sage"
  ) -> VaultReleaseParams {
    .init(
      content: content, payload: Data(words.utf8).base64EncodedString(), envelope: envelope,
      run: "run_1", origin: origin, root: root, authority: authority, wrap: wrap, hostWrap: hostWrap
    )
  }

  func release(_ params: VaultReleaseParams) async throws -> [String: String] {
    let answer: VaultReleaseResult = try await b.call(.vaultRelease, params)
    return Dictionary(uniqueKeysWithValues: answer.fields.map { ($0.name, $0.value) })
  }

  /// The owner says yes to it.
  func allowed(_ content: ActionContent) async throws -> VaultReleaseParams {
    let wrap = try b.owner.release(envelope, for: await offer(content))
    return params(content, authority: try approval(content), wrap: wrap)
  }

  func always(_ scope: VaultScope) async throws -> VaultWrap {
    let wrap = try b.owner.hostWrap(of: envelope, for: b.hostPub)
    let signed = try b.sign(b.choiceBody(.always, scope, wrap: wrap))
    return try #require(
      try await b.choose(.always, scope, signed, envelope: envelope).hostWrap)
  }

  func scrub(_ texts: [String], run: String = "run_1") async throws -> VaultScrubResult {
    try await b.call(.vaultScrub, VaultScrubParams(run: run, texts: texts))
  }
}

@Suite("ask.every_way_round") struct VaultAskTests {
  @Test func aYesOpensOnceForItsAct() async throws {
    let uses = try await Uses()
    let content = try uses.content()
    let params = try await uses.allowed(content)
    #expect(try await uses.release(params) == ["user": "sam", "password": password])
    #expect(await lateCode { try await uses.release(params) } != nil)
  }

  /// Whatever of the act changed after the yes, nothing opens.
  @Test func anythingElseThanWhatWasAllowedIsRefused() async throws {
    let uses = try await Uses()
    let content = try uses.content()
    let good = try await uses.allowed(content)
    let others = [
      try uses.content(.site(.init(origin: "https://shop.example.net"))),
      try uses.content(.site(.init(origin: "http://shop.example"))),
      try uses.content(fields: ["password"]), try uses.content(bot: "mara"),
    ]
    for other in others {
      var changed = good
      changed.content = other
      #expect(await lateCode { try await uses.release(changed) } != nil)
    }
    var none = good
    none.wrap = nil
    #expect(await lateCode { try await uses.release(none) } == .needsApproval)
    none.authority = nil
    #expect(await lateCode { try await uses.release(none) } == .needsApproval)
    #expect(try await uses.release(good)["password"] == password)
  }

  /// The key that a device wrapped for one act does not open for the next one.
  @Test func aKeyForAnotherActDoesNotOpen() async throws {
    let uses = try await Uses()
    let (first, second) = (try uses.content(), try uses.content(bot: "mara"))
    let old = try await uses.allowed(first)
    _ = try await uses.offer(second)
    let mixed = uses.params(
      second, authority: try uses.approval(second, nonce: "n-2"), wrap: old.wrap)
    #expect(await lateCode { try await uses.release(mixed) } != nil)
  }

  @Test func anOfferEndsAfterFiveMinutes() async throws {
    let uses = try await Uses()
    let params = try await uses.allowed(uses.content())
    uses.b.clock.advance(VaultReleases.seconds + 1)
    #expect(await lateCode { try await uses.release(params) } != nil)
  }

  /// L82b: a request and a command get it from the tool of the vault, and a page from the one that signs in.
  @Test func aServiceAndACommandGetItFromTheirToolAlone() async throws {
    let vault = ("vault", "use")
    let service = VaultPlace.service(.init(origin: "https://api.example", field: "x-key"))
    let command = VaultPlace.command(.init(prefix: ["gpg", "--import"]))
    let person = VaultPlace.person(.init(account: "acc_1", handle: "kim@example.com"))
    for place in [service, command, person] {
      let uses = try await Uses()
      let good = try await uses.allowed(
        uses.content(place, fields: ["password"], tool: vault))
      #expect(try await uses.release(good) == ["password": password])
      let wrong = try await uses.allowed(uses.content(place, fields: ["password"]))
      #expect(await lateCode { try await uses.release(wrong) } == .policyBlocked)
    }
    let open = VaultPlace.service(.init(origin: "http://api.example", field: "x-key"))
    let nobody = VaultPlace.person(.init(account: "acc_1", handle: ""))
    let nothing = VaultPlace.command(.init(prefix: []))
    for place in [open, nobody, nothing, shop] {
      let uses = try await Uses()
      let params = try await uses.allowed(uses.content(place, fields: ["password"], tool: vault))
      #expect(await lateCode { try await uses.release(params) } == .policyBlocked)
    }
  }

  /// R-728: into a file with the tool of the vault, and to a model with the act that reads aloud and with no other.
  @Test func aDocumentAndAModelGetItFromTheirActAlone() async throws {
    let (use, read) = (("vault", "use"), ("vault", "read"))
    let document = VaultPlace.document(.init(name: "form.pdf"))
    let reader = VaultPlace.reader(.init(provider: "made-up", name: "Made Up AI"))
    let person = VaultPlace.person(.init(account: "acc_1", handle: "kim@example.com"))
    let cases: [(VaultPlace, (String, String), Bool)] = [
      (document, use, true), (reader, read, true),
      (document, read, false), (reader, use, false), (person, read, false),
      (.document(.init(name: "")), use, false),
      (.reader(.init(provider: "", name: "x")), read, false),
    ]
    for (place, tool, opens) in cases {
      let uses = try await Uses()
      let params = try await uses.allowed(uses.content(place, fields: ["password"], tool: tool))
      if opens {
        #expect(try await uses.release(params) == ["password": password])
      } else {
        #expect(await lateCode { try await uses.release(params) } == .policyBlocked)
      }
    }
  }

  /// The key of a file goes to a person, alone. Nothing else ever gets it.
  @Test func aFileGoesToAPersonAlone() async throws {
    let tool = ("vault", "use")
    let person = VaultPlace.person(.init(account: "acc_1", handle: "kim@example.com"))
    let service = VaultPlace.service(.init(origin: "https://api.example", field: "x-key"))
    let document = VaultPlace.document(.init(name: "form.pdf"))
    let good = try await Uses(hasFile: true)
    let params = try await good.allowed(good.content(person, fields: ["file"], tool: tool))
    #expect(try await good.release(params) == ["file": "made up"])
    for (place, fields) in [
      (person, ["file", "password"]), (service, ["file"]), (document, ["file"]),
    ] {
      let uses = try await Uses(hasFile: true)
      let params = try await uses.allowed(uses.content(place, fields: fields, tool: tool))
      #expect(await lateCode { try await uses.release(params) } == .policyBlocked)
    }
  }

  /// "Always" for a model is for its provider, whatever the owner calls it by now.
  @Test func alwaysForAModelIsForItsProvider() async throws {
    let read = ("vault", "read")
    let uses = try await Uses()
    let place = { (provider: String, name: String) in
      VaultPlace.reader(.init(provider: provider, name: name))
    }
    let wrap = try await uses.always(
      .init(places: [place("made-up", "Made Up AI")], everyBot: false, bots: ["sage"]))
    let renamed = uses.params(
      try uses.content(place("made-up", "Mine"), fields: ["password"], tool: read), hostWrap: wrap)
    #expect(try await uses.release(renamed) == ["password": password])
    let other = uses.params(
      try uses.content(place("other", "Made Up AI"), fields: ["password"], tool: read),
      hostWrap: wrap)
    #expect(await lateCode { try await uses.release(other) } == .needsApproval)
  }

  /// "Always" is for the very header and the very words.
  @Test func alwaysHoldsForTheVeryServiceAndCommand() async throws {
    let vault = ("vault", "use")
    let service = VaultPlace.service(.init(origin: "https://api.example", field: "x-key"))
    let command = VaultPlace.command(.init(prefix: ["gpg", "--import"]))
    let uses = try await Uses()
    let wrap = try await uses.always(
      .init(places: [service, command], everyBot: false, bots: ["sage"]))
    let others: [VaultPlace] = [
      .service(.init(origin: "https://api.example", field: "x-other")),
      .command(.init(prefix: ["gpg"])), .command(.init(prefix: ["gpg", "--import", "x"])),
      .command(.init(prefix: ["gpg", "--import"], cwd: "keys")),
      .command(.init(prefix: ["gpg", "--import"], folders: ["fld_1"])),
    ]
    for (place, opens) in [(service, true), (command, true)] + others.map({ ($0, false) }) {
      let params = uses.params(
        try uses.content(place, fields: ["password"], tool: vault), hostWrap: wrap)
      if opens {
        #expect(try await uses.release(params) == ["password": password])
      } else {
        #expect(await lateCode { try await uses.release(params) } == .needsApproval)
      }
    }
  }

  /// "Never" and removal win over a yes that was given before.
  @Test func neverWins() async throws {
    let uses = try await Uses()
    let params = try await uses.allowed(uses.content())
    _ = try await uses.b.choose(.never, .init(places: [shop], everyBot: true, bots: []))
    #expect(await lateCode { try await uses.release(params) } == .policyBlocked)
    #expect(await lateCode { try await uses.offer(try uses.content()) } == .policyBlocked)
  }

  /// The seed of a code is computed with, and nobody is handed it.
  @Test func theSeedNeverLeaves() async throws {
    let uses = try await Uses()
    let content = try uses.content(fields: ["password", "seed"])
    let params = try await uses.allowed(content)
    #expect(await lateCode { try await uses.release(params) } == .invalidArgument)
  }
}

@Suite("always.origin") struct VaultAlwaysTests {
  private let scope = VaultScope(places: [shop], everyBot: false, bots: ["sage"])

  @Test func alwaysOpensForItsPlaceItsBotAndTheOwnersRunsAlone() async throws {
    let uses = try await Uses()
    let content = try uses.content()
    let unsigned = uses.params(
      content,
      hostWrap: try VaultWrap(
        uses.b.owner.hostWrap(of: uses.envelope, for: uses.b.hostPub), for: uses.b.hostPub))
    #expect(await lateCode { try await uses.release(unsigned) } == .needsApproval)

    let wrap = try await uses.always(scope)
    let good = uses.params(content, hostWrap: wrap)
    #expect(try await uses.release(good)["password"] == password)
    let elsewhere = try uses.content(.site(.init(origin: "https://shop.example:8443")))
    let refused = [
      uses.params(content, hostWrap: wrap, origin: .other),
      uses.params(content, hostWrap: wrap, origin: .jobFired),
      uses.params(content, hostWrap: wrap, root: "mara"),
      uses.params(try uses.content(bot: "mara"), hostWrap: wrap),
      uses.params(elsewhere, hostWrap: wrap),
    ]
    for params in refused {
      #expect(await lateCode { try await uses.release(params) } == .needsApproval)
    }
    _ = try await uses.b.choose(.ask, scope)
    #expect(await lateCode { try await uses.release(good) } == .needsApproval)
  }
}

/// L83: a card pays by the one tool that pays, for the sum that was signed.
@Suite("card.only_here") struct VaultCardTests {
  private let fields = ["code", "expiry", "number"]
  private let mug = Payment(intent: "cart-1", total: 1840, currency: "EUR")
  private let buy = ("buy", "checkout")

  @Test func aYesPaysOnceAtItsShop() async throws {
    let uses = try await Uses(isCard: true)
    let params = try await uses.allowed(uses.content(fields: fields, tool: buy, payment: mug))
    #expect(
      try await uses.release(params) == [
        "number": cardNumber, "code": "737", "expiry": "2031-04",
      ])
    #expect(await lateCode { try await uses.release(params) } != nil)
    // As a page writes it, it is found too.
    let shown = try await uses.scrub(["Paid with 4242 4242 4242 4242, ending 4242."])
    #expect(shown.texts == ["Paid with [vault: Shop], ending 4242."])
  }

  @Test func anotherSumIsNotTheOneThatWasAllowed() async throws {
    let uses = try await Uses(isCard: true)
    var params = try await uses.allowed(uses.content(fields: fields, tool: buy, payment: mug))
    let more = Payment(intent: "cart-1", total: 18400, currency: "EUR")
    params.content = try uses.content(fields: fields, tool: buy, payment: more)
    #expect(await lateCode { try await uses.release(params) } == .approvalMismatch)
  }

  /// No other tool gets a card, the one that pays gets nothing else, and nobody gets the PIN.
  @Test func nothingElseOpensIt() async throws {
    let service = VaultPlace.service(.init(origin: "https://api.example", field: "x-key"))
    for (place, tool, payment) in [
      (shop, ("sign_in", "sign_in"), nil), (shop, ("sign_in", "sign_in"), mug), (shop, buy, nil),
      (service, ("vault", "use"), nil), (service, ("vault", "use"), mug), (service, buy, mug),
      (shop, ("buy", "find"), mug),
    ] as [(VaultPlace, (String, String), Payment?)] {
      let uses = try await Uses(isCard: true)
      let params = try await uses.allowed(
        uses.content(place, fields: ["number"], tool: tool, payment: payment))
      #expect(await lateCode { try await uses.release(params) } == .policyBlocked)
    }
    let login = try await Uses()
    let params = try await login.allowed(
      login.content(fields: ["password"], tool: buy, payment: mug))
    #expect(await lateCode { try await login.release(params) } == .policyBlocked)
    let uses = try await Uses(isCard: true)
    let pin = try await uses.allowed(
      uses.content(fields: ["number", "pin"], tool: buy, payment: mug))
    #expect(await lateCode { try await uses.release(pin) } == .invalidArgument)
  }

  @Test func alwaysPaysWithinWhatWasSignedAlone() async throws {
    let uses = try await Uses(isCard: true)
    let limit = CardLimit(
      perPurchase: 2000, perMonth: 6000, currency: "EUR", shops: ["https://shop.example"])
    let wrap = try await uses.always(
      .init(places: [shop], everyBot: true, bots: [], limit: limit))
    func params(_ payment: Payment, at place: VaultPlace = shop) throws -> VaultReleaseParams {
      uses.params(
        try uses.content(place, fields: fields, tool: buy, payment: payment), hostWrap: wrap)
    }
    #expect(try await uses.release(params(mug))["number"] == cardNumber)
    for payment in [
      Payment(intent: "cart-2", total: 2001, currency: "EUR"),
      Payment(intent: "cart-2", total: 1840, currency: "USD"),
      Payment(intent: "cart-2", total: 1840, currency: "EUR", once: true),
    ] {
      #expect(await lateCode { try await uses.release(params(payment)) } == .needsApproval)
    }
    let other = VaultPlace.site(.init(origin: "https://other.example"))
    #expect(await lateCode { try await uses.release(params(mug, at: other)) } == .needsApproval)
  }

  /// The owner signs "any amount" in the app, for the shops that stand there.
  @Test func anyAmountIsAnyAmountAtItsShop() async throws {
    let uses = try await Uses(isCard: true)
    let wrap = try await uses.always(
      .init(places: [shop], everyBot: true, bots: [], limit: .init(currency: "USD")))
    let other = VaultPlace.site(.init(origin: "https://other.example"))
    for (place, opens) in [(shop, true), (other, false)] {
      let params = uses.params(
        try uses.content(place, fields: fields, tool: buy, payment: mug), hostWrap: wrap)
      let code = await lateCode { try await uses.release(params) }
      #expect(code == (opens ? nil : .needsApproval))
    }
  }
}

@Suite("scrub.after_use") struct VaultScrubTests {
  private func used() async throws -> Uses {
    let uses = try await Uses()
    _ = try await uses.release(uses.allowed(uses.content()))
    return uses
  }

  @Test func everySpellingGoes() async throws {
    let uses = try await used()
    let spelled = [
      password, password.uppercased(), "Heron%23Mast%2077%2Fb", "Heron%23Mast+77%2Fb",
      "Heron#Mast 77\\/b", Data(password.utf8).base64EncodedString(), "Heron#\nMast-77/b",
    ]
    let answer = try await uses.scrub(spelled.map { "before \($0) after" })
    #expect(answer.texts == spelled.map { _ in "before [vault: Shop] after" })
    #expect(answer.found == spelled.count)
    let plain = ["sam bought a mast", "", "Heron"]
    #expect(try await uses.scrub(plain).texts == plain)
  }

  /// Nobody can say what a text holds when it is not known what the run was given.
  @Test func anUnknownRunIsNotCalledClean() async throws {
    let uses = try await used()
    #expect(await lateCode { try await uses.scrub(["x"], run: "run_2") } == .notFound)
    let _: JSONValue = try await uses.b.call(.vaultRunEnd, VaultRunEndParams(run: "run_1"))
    #expect(await lateCode { try await uses.scrub(["x"]) } == .notFound)
  }

  /// After a restart of Xinu Host the work goes on: "Always" has the values looked for again, and none comes out.
  @Test func whatWasLostIsLookedForAgainAndDoesNotComeOut() async throws {
    let uses = try await Uses()
    let wrap = try await uses.always(.init(places: [shop], everyBot: false, bots: ["sage"]))
    var again = uses.params(try uses.content(), hostWrap: wrap)
    again.hold = true
    #expect(await lateCode { try await uses.scrub(["x"]) } == .notFound)
    #expect(try await uses.release(again).isEmpty)
    #expect(try await uses.scrub(["it is \(password)."]).texts == ["it is [vault: Shop]."])
    let digest = try actionDigest(uses.content())
    #expect(
      await lateCode {
        let _: VaultCodeResult = try await uses.b.call(
          .vaultCode, VaultCodeParams(digest: digest, run: "run_1"))
      } == .notFound)
    var other = uses.params(try uses.content(bot: "mara"), hostWrap: wrap)
    other.hold = true
    #expect(await lateCode { try await uses.release(other) } == .needsApproval)
  }

  /// The code goes with the password of the same sign-in, and it is looked for like any other value.
  @Test func theCodeOfASignIn() async throws {
    let uses = try await used()
    let digest = try actionDigest(uses.content())
    let answer: VaultCodeResult = try await uses.b.call(
      .vaultCode, VaultCodeParams(digest: digest, run: "run_1"))
    #expect(answer.code == (try OneTimeCode(seed)?.digits(at: uses.b.clock.now())))
    #expect(
      try await uses.scrub(["your code \(answer.code)."]).texts == ["your code [vault: code]."])
    #expect(
      await lateCode {
        let _: VaultCodeResult = try await uses.b.call(
          .vaultCode, VaultCodeParams(digest: digest, run: "run_2"))
      } == .notFound)
  }
}

@Suite struct OneTimeCodeTests {
  /// The table of RFC 6238.
  @Test(arguments: [
    (59, "94287082"), (1_111_111_109, "07081804"), (1_111_111_111, "14050471"),
    (1_234_567_890, "89005924"), (2_000_000_000, "69279037"),
  ]) func theTableOfTheStandard(seconds: Int, code: String) throws {
    let made = try #require(OneTimeCode("otpauth://totp/Shop:sam?secret=\(seed)&digits=8"))
    #expect(try made.digits(at: Date(timeIntervalSince1970: Double(seconds))) == code)
    let short = try #require(OneTimeCode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq"))
    #expect(
      try short.digits(at: Date(timeIntervalSince1970: Double(seconds))) == String(code.suffix(6)))
  }

  @Test func sha256AndWhatIsNoSeed() throws {
    let long = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA"
    let link = "otpauth://totp/Shop?secret=\(long)&digits=8&algorithm=SHA256"
    #expect(try OneTimeCode(link)?.digits(at: Date(timeIntervalSince1970: 59)) == "46119246")
    for text in ["", "short", "otpauth://hotp/Shop?secret=\(seed)", "not base 32!!"] {
      #expect(OneTimeCode(text) == nil)
    }
  }
}

/// L82b: a text with a kept secret in it. The value goes from the vault into the text, and the answer holds nothing of it.
@Suite("sink.text", .timeLimit(.minutes(1))) struct VaultTextTests {
  private let w: TextWorld
  private let desk: TextDesk
  private var uses: Uses
  private let standIn = "[vault: Shop, sam]"
  private let toSam = VaultPlace.person(.init(account: "acc_1", handle: sam))

  init() async throws {
    w = try TextWorld()
    w.texts.chat(samChat, [sam])
    w.texts.chat("group-1", [sam, kim], group: true)
    w.texts.chat("any;-;\(kim)", [kim])
    uses = try await Uses(in: (w.host.state, w.host.clock))
    uses.words = "To: Sam (\(sam))\nFrom: Messages\n\nIt is \(standIn), as you asked."
    desk = TextDesk(
      state: w.host.state, store: w.store, proof: w.proof, mac: w.host.mac, vault: uses.b.sealer)
  }
  private var sent: [String] { w.app.taken.withLock { $0.map(\.text) } }

  private func give(
    _ use: VaultReleaseParams, chat: String = samChat, id: String = "act_1", standIn: String? = nil
  ) async throws -> Receipt {
    let p = TextGiveParams(use: use, id: id, chat: chat, standIn: standIn ?? self.standIn)
    return try fromJSON(Receipt.self, await desk.handle(.appleMessagesGive, jsonValue(p)))
  }
  private func content(_ place: VaultPlace? = nil) throws -> ActionContent {
    try uses.content(place ?? toSam, fields: ["password"], tool: ("vault", "use"))
  }

  @Test func theValueStandsInTheOneTextThatWasAllowed() async throws {
    let use = try await uses.allowed(content())
    let receipt = try await give(use)
    #expect(sent == ["It is \(password), as you asked."])
    let readBack = try await w.became("act_1")
    #expect(readBack.state == .sent)
    #expect(readBack.receipt?.ref["messageId"] == receipt.ref["messageId"])
    #expect(receipt.level == .readBack)
    #expect(!String(decoding: try JSONEncoder().encode(receipt), as: UTF8.self).contains(password))
    // The same yes opens nothing a second time.
    #expect(await lateCode { try await give(use) } == .conflict)
    #expect(await lateCode { try await give(use, id: "act_2") } == .approvalMismatch)
    #expect(sent.count == 1)
    // It is looked for in what the run reads next.
    #expect(try await uses.scrub(["he wrote \(password)"]).found == 1)
  }

  @Test func nobodyElseGetsItAndNoOtherWordsDo() async throws {
    let use = try await uses.allowed(content())
    #expect(await lateCode { try await give(use, chat: "any;-;\(kim)") } == .approvalMismatch)
    #expect(await lateCode { try await give(use, chat: "group-1") } == .approvalMismatch)
    #expect(await lateCode { try await give(use, chat: "nowhere") } == .notFound)
    #expect(await lateCode { try await give(use, standIn: "It") } == .invalidArgument)
    #expect(await lateCode { try await give(use, standIn: "[vault: Other]") } == .invalidArgument)
    w.host.mac.lock()
    #expect(await lateCode { try await give(use) } == .hostLocked)
    w.host.mac.lock(false)
    #expect(sent.isEmpty)
    // None of these used the yes up.
    _ = try await give(use)
    #expect(sent.count == 1)
  }

  @Test func alwaysIsForThisPersonAlone() async throws {
    let wrap = try await uses.always(.init(places: [toSam], everyBot: false, bots: ["sage"]))
    _ = try await give(uses.params(content(), hostWrap: wrap))
    #expect(sent.count == 1)
    let toKim = VaultPlace.person(.init(account: "acc_1", handle: kim))
    let other = uses.params(try content(toKim), hostWrap: wrap)
    #expect(
      await lateCode { try await give(other, chat: "any;-;\(kim)", id: "act_2") } == .needsApproval)
    #expect(sent.count == 1)
  }
}
