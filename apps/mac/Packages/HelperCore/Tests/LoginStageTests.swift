import CryptoKit
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

@testable import HelperCore

private let address = "https://accounts.example/sign-in"
private let account = "acc_01JZ0000000000000000000001"

/// The helper with the desk for logins, a phone that can sign and one that cannot.
private struct Bench {
  let host: TestHost
  let phone = TestDevice("0")
  let key = SoftwareHostKey()
  let vault: VaultSealer
  let desk: LoginDesk

  init() throws {
    host = try TestHost()
    try host.add(phone)
    vault = VaultSealer(host: key, vault: host.vault, state: host.state, clock: host.clock)
    desk = LoginDesk(state: host.state, vault: vault, clock: host.clock)
  }

  func begin(
    from: String = "sheet", fields: [String] = ["username", "password"], of other: String = account,
    attempt: String = "try-1", device: TestDevice? = nil
  ) async throws -> String {
    let answer = try await desk.handle(
      .credStageBegin,
      .object([
        "deviceId": .string((device ?? phone).id), "account": .string(other),
        "space": .string("personal"), "address": .string(address), "attempt": .string(attempt),
        "from": .string(from), "fields": .array(fields.map { .string($0) }),
      ]))
    return try #require(answer.fields["stageId"]?.text)
  }
  func put(_ id: String, _ field: String, _ value: String) async throws {
    _ = try await desk.handle(
      .credStagePut,
      .object(["stageId": .string(id), "field": .string(field), "value": .string(value)]))
  }
  func seal(_ id: String) async throws -> String {
    let answer = try await desk.handle(.credStageSeal, .object(["stageId": .string(id)]))
    return try #require(answer.fields["token"]?.text)
  }
  /// A stage with a login in it, and its token.
  func login(_ password: String = "blue-horse-7") async throws -> (id: String, token: String) {
    let id = try await begin()
    try await put(id, "username", "ana")
    try await put(id, "password", password)
    return (id, try await seal(id))
  }

  func sign(
    _ token: String, keep: Bool = false, by device: TestDevice? = nil,
    _ change: (inout OwnerSiteFill) -> Void = { _ in }
  ) throws -> OwnerSigned {
    let device = device ?? phone
    var fill = OwnerSiteFill(
      expiresAt: host.clock.millis() + 60_000, epoch: 7, deviceId: device.id,
      nonce: UUID().uuidString, account: account, address: address, attempt: "try-1", token: token,
      keep: keep)
    change(&fill)
    let body = try canonicalJson(fill)
    return OwnerSigned(
      body: body, keyId: device.approveId, signature: try signature(body, device.approve))
  }
  func release(_ id: String, _ signed: OwnerSigned) async throws -> [String: String] {
    let answer = try await desk.handle(
      .credReleaseForFill, .object(["stageId": .string(id), "authority": try jsonValue(signed)]))
    let fields = try fromJSON(StageReleased.self, answer).fields
    return Dictionary(uniqueKeysWithValues: fields.map { ($0.name.rawValue, $0.value) })
  }
  func keep(
    _ id: String, op: String = "op-1", over known: VaultKnown? = nil, for ownerPub: String? = nil
  ) async throws -> VaultSealed {
    var p: JSONObject = [
      "stageId": .string(id), "op": .string(op),
      "item": .string("itm_01JZ0000000000000000000001"),
    ]
    if let known { p["known"] = try jsonValue(known) }
    if let ownerPub { p["ownerPub"] = .string(ownerPub) }
    return try fromJSON(VaultSealed.self, try await desk.handle(.credStageKeep, .object(p)))
  }
  func values(_ s: VaultSealed) throws -> [String: String] {
    let e = try #require(s.envelope)
    let opened = try VaultBox.open(
      e, try VaultBox.unwrap(try #require(s.hostWrap), with: key, VaultBox.header(e)))
    return Dictionary(uniqueKeysWithValues: try opened.map { ($0.name, try $0.value.text()) })
  }
}

@Suite("a login on its way", .timeLimit(.minutes(2))) struct LoginStageTests {
  @Test func itIsGivenOutOnceAgainstTheSignatureForIt() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    let signed = try b.sign(token)
    #expect(try await b.release(id, signed) == ["username": "ana", "password": "blue-horse-7"])
    #expect(await lateCode { try await b.release(id, signed) } == .notFound)
    #expect(b.desk.stages.count == 0)
  }

  /// Each of these is a signature that is good, for another thing. It ends the stage, so nobody tries twice.
  @Test(arguments: [
    "account", "address", "attempt", "token", "epoch", "time", "device", "signature", "kind",
  ])
  func aSignatureForAnythingElseGetsNothing(what: String) async throws {
    let b = try Bench()
    let other = TestDevice("1")
    try b.host.add(other)
    let (id, token) = try await b.login()
    var signed = try b.sign(token, by: what == "device" ? other : nil) { fill in
      switch what {
      case "account": fill.account = "acc_01JZ0000000000000000000002"
      case "address": fill.address = "https://accounts.example.evil.test/sign-in"
      case "attempt": fill.attempt = "try-2"
      case "token": fill.token = String(token.reversed())
      case "epoch": fill.epoch = 6
      case "time": fill.expiresAt = b.host.clock.millis()
      default: break
      }
    }
    if what == "signature" { signed.signature = try signature("another text", b.phone.approve) }
    if what == "kind" {
      let body = try canonicalJson(
        OwnerResume(
          expiresAt: b.host.clock.millis() + 60_000, epoch: 7, deviceId: b.phone.id, nonce: "n"))
      signed = OwnerSigned(
        body: body, keyId: b.phone.approveId, signature: try signature(body, b.phone.approve))
    }
    let expected: ErrorCode =
      switch what {
      case "epoch": .staleEpoch
      case "time": .approvalExpired
      case "signature": .badSignature
      default: .approvalMismatch
      }
    #expect(await lateCode { try await b.release(id, signed) } == expected)
    #expect(await lateCode { try await b.release(id, try b.sign(token)) } == .notFound)
  }

  @Test func aDeviceThatWasSentAwayReleasesNothing() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    let signed = try b.sign(token)
    try b.host.state.change { $0.devices[b.phone.id]?.revoked = true }
    #expect(await lateCode { try await b.release(id, signed) } == .deviceRevoked)
  }

  @Test func onlyADeviceThatCanSignGetsAStage() async throws {
    let b = try Bench()
    let watch = TestDevice("2")
    #expect(await lateCode { try await b.begin(device: watch) } == .policyBlocked)
    #expect(b.desk.stages.count == 0)
  }

  @Test func itTakesItsOwnFieldsUntilItIsSealed() async throws {
    let b = try Bench()
    let id = try await b.begin()
    try await b.put(id, "username", "ana")
    #expect(await lateCode { try await b.seal(id) } == .conflict)
    try await b.put(id, "password", "blue-horse-7")
    let token = try await b.seal(id)
    #expect(bytes(ofBase64url: token)?.count == 32)
    #expect(try await b.seal(id) == token)
    #expect(await lateCode { try await b.put(id, "password", "another") } == .invalidArgument)
    #expect(await lateCode { try await b.release(id, try b.sign(token)) } == .notFound)

    for (field, value) in [
      ("code", "123456"), ("password", ""), ("password", String(repeating: "é", count: 513)),
    ] {
      let id = try await b.begin()
      #expect(await lateCode { try await b.put(id, field, value) } == .invalidArgument)
      #expect(await lateCode { try await b.put(id, "username", "ana") } == .notFound)
    }
    for (from, fields) in [
      ("sheet", ["code"]), ("code", ["password"]), ("code", ["code", "password"]),
      ("sheet", ["password", "password"]), ("sheet", []),
    ] {
      #expect(
        await lateCode { try await b.begin(from: from, fields: fields) } == .invalidArgument)
    }
  }

  @Test func itIsGoneAfterTwoMinutesByItself() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    await until { b.host.clock.waits(LoginStages.seconds) }
    b.host.clock.advance(119)
    #expect(b.desk.stages.count == 1)
    b.host.clock.advance(1)
    await until { b.desk.stages.count == 0 }
    #expect(await lateCode { try await b.release(id, try b.sign(token)) } == .notFound)
  }

  @Test func oneForAnAccountAndFourInAll() async throws {
    let b = try Bench()
    let (first, token) = try await b.login()
    _ = try await b.login()
    #expect(await lateCode { try await b.release(first, try b.sign(token)) } == .notFound)
    for n in 2...4 { _ = try await b.begin(of: "acc_01JZ000000000000000000000\(n)") }
    #expect(
      await lateCode { try await b.begin(of: "acc_01JZ0000000000000000000005") } == .conflict)
    #expect(b.desk.stages.count == 4)
  }

  @Test func aCodeGoesWithTheSignatureThatReleasedTheLogin() async throws {
    let b = try Bench()
    let code = { () async throws -> String in
      let id = try await b.begin(from: "code", fields: ["code"])
      try await b.put(id, "code", "482913")
      _ = try await b.seal(id)
      return id
    }
    let (id, token) = try await b.login()
    let signed = try b.sign(token, keep: true)
    let early = try await code()
    #expect(await lateCode { try await b.release(early, signed) } != nil)
    _ = try await b.release(id, signed)
    // One that was not sealed gives nothing, also when its value is there.
    let open = try await b.begin(from: "code", fields: ["code"])
    try await b.put(open, "code", "482913")
    #expect(await lateCode { try await b.release(open, signed) } == .approvalMismatch)
    // Another signature of the owner's, which released nothing.
    #expect(await lateCode { try await b.release(try await code(), try b.sign(token)) } != nil)
    b.host.clock.advance(120)
    for _ in 1...LoginStages.mostCodes {
      #expect(try await b.release(try await code(), signed) == ["code": "482913"])
    }
    #expect(await lateCode { try await b.release(try await code(), signed) } != nil)
    // The login that waits to be kept is still there.
    #expect(try await b.keep(id).how == .new)
  }

  @Test func aCodeComesTooLateAfterFiveMinutes() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    let signed = try b.sign(token)
    _ = try await b.release(id, signed)
    b.host.clock.advance(300)
    let code = try await b.begin(from: "code", fields: ["code"])
    try await b.put(code, "code", "482913")
    _ = try await b.seal(code)
    #expect(await lateCode { try await b.release(code, signed) } != nil)
  }

  @Test func itIsKeptOnlyWhenTheOwnerSignedForThat() async throws {
    let b = try Bench()
    let (unused, _) = try await b.login()
    #expect(await lateCode { try await b.keep(unused) } == .notFound)
    let (id, token) = try await b.login()
    _ = try await b.release(id, try b.sign(token, keep: false))
    #expect(await lateCode { try await b.keep(id) } == .notFound)
  }

  @Test func whatIsKeptIsALoginOfTheVault() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    let signed = try b.sign(token, keep: true)
    _ = try await b.release(id, signed)
    // Asked again, by the same order, by another or with one more value: nothing comes, and the login still waits.
    #expect(await lateCode { try await b.release(id, signed) } == .notFound)
    let another = try b.sign("other", keep: true)
    #expect(await lateCode { try await b.release(id, another) } == .notFound)
    #expect(await lateCode { try await b.put(id, "password", "red-horse-9") } == .notFound)
    let sealed = try await b.keep(id)
    #expect(sealed.how == .new && sealed.version == 1)
    #expect(sealed.envelope?.kind == .login && sealed.envelope?.space == "personal")
    #expect(try b.values(sealed) == ["user": "ana", "password": "blue-horse-7"])
    // The answer was lost: the same one again, and nobody else gets one.
    #expect(try await b.keep(id) == sealed)
    #expect(await lateCode { try await b.keep(id, op: "op-2") } == .conflict)
    _ = try await b.desk.handle(.credStageDrop, .object(["stageId": .string(id)]))
    #expect(await lateCode { try await b.keep(id) } == .notFound)
  }

  @Test func twoThatKeepItAtOnceGetNoOthersAnswer() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    _ = try await b.release(id, try b.sign(token, keep: true))
    let first = try await b.keep(id)
    // Both had seen that nothing was sealed yet, and the second one comes a moment later.
    #expect(try b.desk.stages.kept(id, "op-1", first) == first)
    #expect(await lateCode { try b.desk.stages.kept(id, "op-2", first) } == .conflict)
  }

  @Test func aNewPasswordIsANewVersionOfTheSameItem() async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    _ = try await b.release(id, try b.sign(token, keep: true))
    let first = try await b.keep(id)
    let known = VaultKnown(
      envelope: try #require(first.envelope), hostWrap: first.hostWrap, newest: 1, named: false)

    let (second, again) = try await b.login("green-horse-8")
    _ = try await b.release(second, try b.sign(again, keep: true))
    let next = try await b.keep(second, over: known)
    #expect(next.how == .version && next.version == 2 && next.item == first.item)
    #expect(try b.values(next) == ["user": "ana", "password": "green-horse-8"])
  }

  /// Somebody else may have signed in with a password alone. The daemon then names no item, and nothing of the login that
  /// lies there goes into the new one. Where it names one, the name and the seed of the codes stay with it.
  @Test(arguments: [true, false])
  func aPasswordAloneTakesOverOnlyWhatIsNamed(isNamed: Bool) async throws {
    let b = try Bench()
    let old = try b.vault.seal(
      login: [
        VaultFieldBytes(name: "user", secret: false, value: SecretBytes(copying: "ana".utf8)),
        VaultFieldBytes(name: "password", secret: true, value: SecretBytes(copying: "one".utf8)),
        VaultFieldBytes(name: "seed", secret: true, value: SecretBytes(copying: "JBSWY3DP".utf8)),
      ], item: "itm_01JZ0000000000000000000009", space: "personal", over: nil, for: nil)
    let known = VaultKnown(
      envelope: try #require(old.envelope), hostWrap: old.hostWrap, newest: 1, named: true)

    let id = try await b.begin(fields: ["password"])
    try await b.put(id, "password", "green-horse-8")
    _ = try await b.release(id, try b.sign(try await b.seal(id), keep: true))
    let sealed = try await b.keep(id, over: isNamed ? known : nil)
    #expect(sealed.how == (isNamed ? .version : .new))
    #expect((sealed.item == old.item) == isNamed && sealed.version == (isNamed ? 2 : 1))
    #expect(
      try b.values(sealed)
        == (isNamed
          ? ["user": "ana", "password": "green-horse-8", "seed": "JBSWY3DP"]
          : ["password": "green-horse-8"]))
  }

  /// The vault was never set up, nobody opens it any more, or the devices hold another key than this Mac: a login that was
  /// closed for the owner's key here would be lost, so this Mac keeps its way in until one key is agreed.
  @Test func aLoginIsClosedOnlyForAKeyThatTheDevicesHold() async throws {
    let (here, other) = (OwnerKey().pub, OwnerKey().pub)
    let states: [(String?, String?)] = [(nil, nil), (nil, other), (here, nil), (here, other)]
    for (mine, theirs) in states {
      let b = try Bench()
      if let mine {
        try b.host.vault.write(VaultSealer.ownerName, try #require(bytes(ofBase64url: mine)))
      }
      let (id, token) = try await b.login()
      _ = try await b.release(id, try b.sign(token, keep: true))
      let sealed = try await b.keep(id, for: theirs)
      #expect(sealed.envelope?.owner == nil)
      #expect(try b.values(sealed) == ["user": "ana", "password": "blue-horse-7"])
    }
  }

  /// Whatever the owner chose for the item, "Never" and "Always" too, only they open a login that is kept now.
  @Test(arguments: [VaultChoice.never, .ask, .always])
  func aLoginThatIsKeptOpensForTheOwnerAlone(choice: VaultChoice) async throws {
    let b = try Bench()
    let (id, token) = try await b.login()
    _ = try await b.release(id, try b.sign(token, keep: true))
    let first = try await b.keep(id)
    let owner = OwnerKey()
    try b.host.vault.write(
      VaultSealer.ownerName, try #require(bytes(ofBase64url: owner.pub)))
    try b.host.state.change { $0.vaultChosen = [first.item: .init(choice: choice)] }
    let known = VaultKnown(
      envelope: try #require(first.envelope), hostWrap: first.hostWrap, newest: 1, named: false)
    let (second, again) = try await b.login("green-horse-8")
    _ = try await b.release(second, try b.sign(again, keep: true))
    let next = try await b.keep(second, over: known, for: owner.pub)
    #expect(next.how == .version && next.hostWrap == nil)
    let opened = try owner.open(try #require(next.envelope))
    #expect(try opened.first { $0.name == "password" }?.value.text() == "green-horse-8")
  }

  @Test func theEndOfTheChannelEndsThemAll() async throws {
    let b = try Bench()
    let host = try TestHost(handlers: ["cred": b.desk])
    try host.add(b.phone)
    let wire = Wire(host.service)
    try await wire.greet()
    let answer = try await wire.call(
      "cred.stage_begin",
      .object([
        "deviceId": .string(b.phone.id), "account": .string(account),
        "space": .string("personal"), "address": .string(address), "attempt": .string("try-1"),
        "from": .string("sheet"), "fields": .array([.string("password")]),
      ]))
    // No switch was turned on for it.
    #expect(answer.object("result")["stageId"]?.text?.count == 22)
    #expect(b.desk.stages.count == 1)
    await wire.close()
    await until { b.desk.stages.count == 0 }
  }
}
