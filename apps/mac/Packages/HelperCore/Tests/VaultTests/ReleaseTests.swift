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

/// A kept login, and what the daemon sends for one use of it.
private struct Uses {
  let b: OwnerBench
  let envelope: VaultEnvelope

  init() async throws {
    b = try OwnerBench()
    try await b.setUp(b.sign(b.setupBody()))
    func field(_ name: String, _ secret: Bool, _ value: String) -> JSONValue {
      .object(["name": .string(name), "secret": .bool(secret), "value": .string(value)])
    }
    let one: JSONObject = [
      "item": .string(b.item), "kind": .string("login"), "title": .string("Shop"),
      "fields": .array([
        field("user", false, "sam"), field("password", true, password), field("seed", true, seed),
      ]),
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
    tool: (String, String) = ("sign_in", "sign_in")
  ) throws -> ActionContent {
    let use = VaultUseTarget(item: b.item, version: 1, fields: fields, place: place)
    return ActionContent(
      tool: tool.0, operation: tool.1, bot: bot, space: "personal", machine: "host",
      binding: 1, target: try jsonValue(use).fields, payloadSha256: sha256Hex(payload))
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
      content: content, payload: Data(payload.utf8).base64EncodedString(), envelope: envelope,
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
    for place in [service, command] {
      let uses = try await Uses()
      let good = try await uses.allowed(
        uses.content(place, fields: ["password"], tool: vault))
      #expect(try await uses.release(good) == ["password": password])
      let wrong = try await uses.allowed(uses.content(place, fields: ["password"]))
      #expect(await lateCode { try await uses.release(wrong) } == .policyBlocked)
    }
    let open = VaultPlace.service(.init(origin: "http://api.example", field: "x-key"))
    let person = VaultPlace.person(.init(account: "acc_1", handle: "kim@example.com"))
    let nothing = VaultPlace.command(.init(prefix: []))
    for place in [open, person, nothing, shop] {
      let uses = try await Uses()
      let params = try await uses.allowed(uses.content(place, fields: ["password"], tool: vault))
      #expect(await lateCode { try await uses.release(params) } == .policyBlocked)
    }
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
