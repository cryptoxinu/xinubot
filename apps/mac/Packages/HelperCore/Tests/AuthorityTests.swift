import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

private let payload = Data(#"{"text":"see you at six"}"#.utf8)
private let subject = Subject.contact(ContactSubject(account: "acc_1", handle: "ctc_1"))

private struct Case {
  let host: TestHost
  let phone = TestDevice("0")
  let verifier: AuthorityVerifier
  var content = ActionContent(
    tool: "messages", operation: "send", bot: "primary", space: "home", machine: "host",
    binding: 1, target: ["to": .string("a")], payloadSha256: sha256Hex(payload))

  init() throws {
    host = try TestHost()
    try host.add(phone)
    try host.state.change { $0.switches = ["apple.messages"] }
    verifier = AuthorityVerifier(state: host.state)
  }

  func operation(
    _ namespace: String = "apple.messages", operation: String = "send", grants: Bool = false
  ) -> ExpectedOperation {
    ExpectedOperation(
      namespace: namespace, tool: "messages", operation: operation, acceptsGrant: grants,
      subject: { _, _ in subject })
  }

  func approval(
    _ change: (inout ApprovalBody) -> Void = { _ in }, by device: TestDevice? = nil
  ) throws -> SignedAuthority {
    let device = device ?? phone
    var body = ApprovalBody(
      actionId: "act_1", digest: try actionDigest(content), decision: .once,
      expiresAt: host.clock.millis() + 60_000, epoch: 7, policyVersion: 1, deviceId: device.id,
      nonce: UUID().uuidString)
    change(&body)
    return try sign(.approval, canonicalJson(body), device)
  }

  func grant(_ change: (inout GrantBody) -> Void = { _ in }) throws -> SignedAuthority {
    let now = host.clock.millis()
    var body = GrantBody(
      grantId: "grt_1", tool: "messages", operation: "send", subject: subject, binding: 1,
      bot: "primary", space: "home", coversTainted: false, coversDisclosure: false,
      scope: .standing,
      maxUses: 2, issuedAt: now - 1000, notAfter: now + 3_600_000, epoch: 7, deviceId: phone.id,
      nonce: "n")
    change(&body)
    return try sign(.grant, canonicalJson(body), phone)
  }

  func sign(_ kind: SignedAuthority.Kind, _ body: String, _ device: TestDevice) throws
    -> SignedAuthority
  {
    SignedAuthority(
      kind: kind, body: body, keyId: device.approveId,
      signature: try signature(body, device.approve))
  }

  func request(_ a: SignedAuthority, _ bytes: Data = payload) -> AuthorityRequest {
    AuthorityRequest(content: content, payload: bytes, authority: a)
  }

  /// Verifies and uses it, and gives the refusal.
  func refusal(_ a: SignedAuthority, _ op: ExpectedOperation? = nil, bytes: Data = payload)
    -> ErrorCode?
  {
    code {
      try verifier.commitUse(
        verifier.verify(request(a, bytes), for: op ?? operation(), now: host.clock.now()))
    }
  }

  func recorded() -> Int { host.state.now.used.count + host.state.now.grantUses.count }
}

@Suite("authority-refusals") struct AuthorityRefusalTests {
  @Test func aGoodApprovalWorksOnce() throws {
    let c = try Case()
    let a = try c.approval()
    #expect(c.refusal(a) == nil)
    #expect(c.refusal(a) == .conflict)
  }

  @Test func twoUsesAtOnceGiveOne() async throws {
    let c = try Case()
    let r = c.request(try c.approval())
    let done = await withTaskGroup(of: Bool.self) { group in
      for _ in 0..<16 {
        group.addTask {
          (try? c.verifier.commitUse(
            c.verifier.verify(r, for: c.operation(), now: c.host.clock.now()))) != nil
        }
      }
      return await group.reduce(0) { $0 + ($1 ? 1 : 0) }
    }
    #expect(done == 1)
  }

  @Test func oneVerdictIsUsedOnce() throws {
    let c = try Case()
    let v = try c.verifier.verify(
      c.request(c.approval()), for: c.operation(), now: c.host.clock.now())
    try c.verifier.commitUse(v)
    #expect(code { try c.verifier.commitUse(v) } == .conflict)
  }

  /// The program of the house believes the same keys as this helper, and hears of each change after it was kept.
  @Test func theHouseHearsOfTheKeysThatSignForTheOwner() throws {
    let c = try Case()
    let tablet = TestDevice("1")
    #expect(HouseApprovals(HelperState()).keys.isEmpty)
    let heard = Mutex<[HouseApprovals]>([])
    let state = c.host.state
    state.onChange { heard.withLock { $0.append(HouseApprovals(state.now)) } }
    try c.host.add(tablet)
    let both = try #require(heard.withLock { $0.last })
    #expect(both.epoch == 7 && Set(both.keys.map(\.id)) == [c.phone.approveId, tablet.approveId])
    let first = try #require(both.keys.first { $0.id == c.phone.approveId })
    #expect(first.device == c.phone.id && first.pub == c.phone.approvePub)
    // What the owner has not called theirs, what waits and what was revoked opens nothing.
    try state.change { $0.devices[tablet.id]?.asked = true }
    #expect(heard.withLock { $0.last }?.keys.map(\.id) == [c.phone.approveId])
    try state.change { $0.keys[c.phone.approveId]?.state = .pending }
    #expect(heard.withLock { $0.last }?.keys.isEmpty == true)
    try state.change {
      $0.keys[c.phone.approveId]?.state = .active
      $0.devices[c.phone.id]?.revoked = true
    }
    #expect(heard.withLock { $0.last }?.keys.isEmpty == true)
    // What changes nothing is no news.
    let before = heard.withLock { $0.count }
    try state.change { _ in }
    #expect(heard.withLock { $0.count } == before)
  }

  @Test func whatIsNotAnActiveKeyIsRefused() throws {
    let c = try Case()
    let stranger = TestDevice("1")
    #expect(c.refusal(try c.approval(by: stranger)) == .badSignature)
    // Signed by the key of the device and not by the one for approvals.
    var a = try c.approval()
    a.signature = try signature(a.body, c.phone.sign)
    #expect(c.refusal(a) == .badSignature)
    a = try c.approval()
    a.body = a.body.replacing("once", with: "never")
    #expect(c.refusal(a) == .badSignature)
    let good = try c.approval()
    try c.host.state.change { $0.keys[c.phone.approveId]?.state = .pending }
    #expect(c.refusal(good) == .badSignature)
    try c.host.state.change { $0.keys[c.phone.approveId]?.state = .retired }
    #expect(c.refusal(good) == .deviceRevoked)
    #expect(c.recorded() == 0)
  }

  @Test func anotherActionIsRefused() throws {
    var c = try Case()
    let a = try c.approval()
    #expect(c.refusal(a, bytes: payload + Data([32])) == .approvalMismatch)
    #expect(c.refusal(a, c.operation(operation: "delete")) == .approvalMismatch)
    let before = c.content
    c.content.target = ["to": .string("b")]
    #expect(c.refusal(a) == .approvalMismatch)
    c.content = before
    c.content.machine = "dev_other"
    #expect(c.refusal(try c.approval()) == .approvalMismatch)
    c.content = before
    #expect(c.refusal(try c.approval { $0.decision = .never }) == .approvalMismatch)
    #expect(c.refusal(try c.approval { $0.deviceId = "dev_other" }) == .approvalMismatch)
    #expect(c.refusal(try c.approval { $0.epoch = 6 }) == .staleEpoch)
    c.host.clock.advance(60)
    #expect(c.refusal(a) == .approvalExpired)
    #expect(c.recorded() == 0)
  }

  @Test func anotherKindIsRefused() throws {
    let c = try Case()
    var a = try c.approval()
    a.kind = .grant
    try c.host.state.change { _ = $0.switches.insert(AuthorityVerifier.textGrants) }
    #expect(c.refusal(a, c.operation(grants: true)) == .approvalMismatch)
  }

  @Test func aGrantNeedsAnOperationThatAcceptsIt() throws {
    let c = try Case()
    #expect(c.refusal(try c.grant()) == .policyBlocked)
    // For texts the owner's extra switch as well.
    #expect(c.refusal(try c.grant(), c.operation(grants: true)) == .policyBlocked)
    #expect(c.recorded() == 0)
    try c.host.state.change { _ = $0.switches.insert(AuthorityVerifier.textGrants) }
    #expect(c.refusal(try c.grant(), c.operation(grants: true)) == nil)
  }

  @Test func aGrantIsHeldToItsLimits() throws {
    let c = try Case()
    try c.host.state.change { _ = $0.switches.insert(AuthorityVerifier.textGrants) }
    let op = c.operation(grants: true)
    let now = c.host.clock.millis()
    let day = 86_400_000
    let refused: [(ErrorCode, (inout GrantBody) -> Void)] = [
      (.approvalExpired, { $0.issuedAt = now - 31 * day }),
      (.approvalExpired, { $0.notAfter = now }),
      (.staleEpoch, { $0.epoch = 6 }),
      (.approvalMismatch, { $0.issuedAt = now + day }),
      (
        .approvalMismatch,
        { $0.subject = .contact(ContactSubject(account: "acc_1", handle: "ctc_2")) }
      ),
      (.approvalMismatch, { $0.binding = 2 }),
      (.approvalMismatch, { $0.operation = "delete" }),
      (.approvalMismatch, { $0.deviceId = "dev_other" }),
    ]
    for (expected, change) in refused { #expect(c.refusal(try c.grant(change), op) == expected) }
    #expect(c.recorded() == 0)
    #expect(c.refusal(try c.grant { $0.issuedAt = now - 29 * day }, op) == nil)
    #expect(c.refusal(try c.grant(), op) == nil)
    #expect(c.refusal(try c.grant(), op) == .conflict)
    try c.host.service.enrolment.grantRevoked("grt_1")
    #expect(c.refusal(try c.grant { $0.maxUses = nil }, op) == .policyBlocked)
  }

  @Test func anOffSwitchComesFirst() throws {
    let c = try Case()
    try c.host.state.change { $0.switches = [] }
    var a = try c.approval()
    a.signature = "x"
    #expect(c.refusal(a) == .permissionMissing)
  }

  @Test func aUseThatIsNotStoredIsNoUse() throws {
    let c = try Case()
    let a = try c.approval()
    c.host.storage.fails.withLock { $0 = true }
    #expect(c.refusal(a) == .toolFailed)
    c.host.storage.fails.withLock { $0 = false }
    #expect(c.refusal(a) == nil)
    // It is remembered after a restart too.
    let again = AuthorityVerifier(state: try StateBox(storage: c.host.storage))
    #expect(
      code { try again.verify(c.request(a), for: c.operation(), now: c.host.clock.now()) }
        == .conflict)
  }

  @Test func theFollowUpWorksOnceForTheSameAction() throws {
    var c = try Case()
    let op = c.operation("cred")
    let a = try c.approval()
    let now = c.host.clock.now()
    let follow = { (c: Case, op: ExpectedOperation, a: SignedAuthority) in
      code { try c.verifier.followUp(c.request(a), for: op, now: now) }
    }
    #expect(follow(c, op, a) == .conflict)
    #expect(c.refusal(a, op) == nil)
    #expect(follow(c, c.operation("cred", operation: "other"), a) == .approvalMismatch)
    #expect(follow(c, c.operation(), a) == .approvalMismatch)
    let before = c.content
    c.content.target = ["to": .string("another account")]
    #expect(follow(c, op, a) == .approvalMismatch)
    c.content = before
    #expect(follow(c, op, a) == nil)
    #expect(follow(c, op, a) == .conflict)
    let late = try c.approval()
    #expect(c.refusal(late, op) == nil)
    c.host.clock.advance(61)
    let end = c.host.clock.now()
    #expect(
      code { try c.verifier.followUp(c.request(late), for: op, now: end) } == .approvalExpired)
  }

  @Test func oldUsesAreForgottenWellAfterTheyExpired() throws {
    let c = try Case()
    #expect(c.refusal(try c.approval()) == nil)
    try c.verifier.prune(now: c.host.clock.now() + 3600)
    #expect(c.recorded() == 1)
    try c.verifier.prune(now: c.host.clock.now() + 2 * 86_400)
    #expect(c.recorded() == 0)
  }
}

private struct Counting: NamespaceHandling {
  let count: @Sendable () -> Void
  func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    count()
    return .object([:])
  }
}

@Suite("epoch-local") struct EpochTests {
  @Test func theDaemonCannotMoveIt() async throws {
    let c = try Case()
    try c.host.daemon.on(
      .daemonStatus, DaemonStatus(serving: true, port: 1, paused: false, epoch: 8, counts: [:]))
    let _: DaemonStatus = try await c.host.daemon.call(.daemonStatus, Nothing())
    #expect(c.host.state.now.epoch == 7)
    #expect(c.refusal(try c.approval { $0.epoch = 8 }) == .staleEpoch)
    #expect(c.refusal(try c.approval()) == nil)
    var inputs = HealthInputs()
    inputs.epoch = 7
    inputs.daemonEpoch = 8
    #expect(healthRows(inputs).contains { $0.component == "epoch" && $0.state == "mismatch" })
  }

  /// What the owner reads and what the handler does are the same.
  @Test func whileTheEpochsDifferNoSignedActionRuns() async throws {
    let reached = Mutex(0)
    let host = try TestHost(handlers: ["apple.messages": Counting { reached.withLock { $0 += 1 } }])
    try host.add(TestDevice("0"), epoch: 7)
    try host.state.change { $0.switches = ["apple.messages"] }
    let wire = Wire(host.service)
    try await wire.greet()
    let content = ActionContent(
      tool: "messages", operation: "send", bot: "primary", space: "home", machine: "host",
      binding: 1, target: [:], payloadSha256: sha256Hex(Data()))
    let authority = SignedAuthority(kind: .approval, body: "b", keyId: "k", signature: "s")
    let signed = JSONValue.object([
      "content": try jsonValue(content), "payload": .string(""),
      "authority": try jsonValue(authority),
    ])
    for (epoch, expected) in [(8, "stale_epoch"), (7, nil)] as [(Int, String?)] {
      host.service.noteEpoch(epoch)
      var inputs = HealthInputs()
      (inputs.epoch, inputs.daemonEpoch) = (host.state.now.epoch, epoch)
      let isSaid = healthRows(inputs).contains { $0.component == "epoch" && $0.state == "mismatch" }
      #expect(isSaid == (expected != nil) && isSaid == host.service.isEpochForeign)
      let answer = try await wire.call("apple.messages.send", signed)
      #expect(answer.object("error").object("data")["code"]?.text == expected)
      #expect(reached.withLock { $0 } == (expected == nil ? 1 : 0))
      // What is not signed goes on.
      let read = try await wire.call("system.session_state", .object([:]))
      #expect(read["result"] != nil)
    }
    #expect(host.state.now.epoch == 7)
    await wire.close()
  }

  @Test func aDaemonThatHasNotNamedItsEpochIsAskedFirst() async throws {
    let host = try TestHost()
    try host.add(TestDevice("0"), epoch: 7)
    #expect(await lateCode { try await host.service.needEpoch(host.daemon) } == .unsupported)
    try host.daemon.on(
      .daemonStatus, DaemonStatus(serving: true, port: 1, paused: false, epoch: 8, counts: [:]))
    #expect(await lateCode { try await host.service.needEpoch(host.daemon) } == .staleEpoch)
    #expect(host.state.now.epoch == 7)
  }

  @Test func aSignedActionNeedsBothEpochs() async throws {
    let host = try TestHost()
    try host.daemon.on(
      .daemonStatus, DaemonStatus(serving: true, port: 1, paused: false, epoch: 8, counts: [:]))
    #expect(host.state.now.epoch == nil)
    #expect(await lateCode { try await host.service.needEpoch(host.daemon) } == .staleEpoch)
    // Before the first pairing that is no fault to tell the owner about.
    #expect(!host.service.isEpochForeign)
  }

  @Test func theSignedOperationsAreKnownFromTheirParameters() {
    let signed = HelperMethod.allCases.filter { HelperSchema.shared.isSigned($0) }.map(\.rawValue)
    #expect(signed.contains("apple.messages.send") && signed.contains("cred.release_for_fill"))
    #expect(signed.contains("cred.otp_latest"))
    #expect(!signed.contains("apple.messages.search") && !signed.contains("system.local_auth"))
  }

  @Test func aSecondPairingDoesNotMoveIt() async throws {
    let p = try PairingCase()
    try p.host.add(TestDevice("9"), epoch: 7)
    try p.epoch(9)
    #expect(try await p.confirm())
    #expect(p.host.state.now.epoch == 7)
  }
}

@Suite("blocked-apps") struct BlockedAppTests {
  private let blocked = BlockedApps(host: "dev.example.host", client: "dev.example.client")

  @Test(arguments: ["dev.example.host", "dev.example.client", "DEV.example.Client"])
  func eachIsRefusedInEveryRole(id: String) {
    #expect(blocked.refuses(target: id, pointerOwner: nil, keyWindow: nil))
    #expect(blocked.refuses(target: "com.example.other", pointerOwner: id, keyWindow: nil))
    #expect(blocked.refuses(target: "com.example.other", pointerOwner: nil, keyWindow: id))
  }

  @Test func othersPass() {
    #expect(!blocked.refuses(target: "a", pointerOwner: "b", keyWindow: nil))
  }
}
