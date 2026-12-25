import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuVerify

@testable import XinuSecurity

private let start = Date(millis: 1_800_000_000_000)

private func content(_ text: String = "See you at seven.") -> ActionContent {
  ActionContent(
    tool: "mail", operation: "send", bot: "sage", space: "personal", machine: "host", binding: 2,
    target: ["account": .string("acc_1"), "to": .array([.string("ana@example.com")])],
    payloadSha256: sha256Hex(text))
}

private func grant(_ content: ActionContent) -> GrantBody {
  GrantBody(
    grantId: "grt_1", tool: content.tool, operation: content.operation,
    subject: .contact(ContactSubject(account: "acc_1", handle: "ana@example.com")),
    binding: content.binding, bot: content.bot, space: content.space, coversTainted: false,
    coversDisclosure: false, scope: .standing, issuedAt: start.millis,
    notAfter: start.millis + 1_000_000, epoch: 4, deviceId: "", nonce: "")
}

private func card(
  text: String = "See you at seven.", createdBy: CardFields.CreatedBy = .engine,
  run: RunId? = nil,
  change: (inout ApprovalCard) -> Void = { _ in }
) throws -> CardRecord {
  let content = content()
  var body = ApprovalCard(
    actionId: "act_1", summary: "Send a mail", target: content.target, account: "acc_1",
    machine: "host", payload: text, digestInput: try canonicalJson(content),
    expiresAt: start.millis + 600_000, epoch: 4, policyVersion: 9, rule: "Mail asks first",
    floor: false, earlier: [], choices: [.once, .always, .never, .deny], grant: grant(content),
    covers: [.tainted])
  change(&body)
  return CardRecord(
    id: "crd_1", threadId: "thr_1", runId: run, state: .open, createdBy: createdBy,
    body: .approval(body))
}

@Suite struct VerifyApproval {
  @Test func acceptsWhatWasHashed() throws {
    let approval = try verify(card())
    #expect(approval.payloadText == "See you at seven.")
    #expect(try approval.digest == actionDigest(content()))
    #expect(approval.choices == [.once, .always, .never, .deny])
  }

  @Test func refusesAnyChange() throws {
    #expect(throws: VerifyError.payloadMismatch) {
      try verify(card(text: "See you at eight."))
    }
    #expect(throws: VerifyError.targetMismatch) {
      try verify(card { $0.target["to"] = .array([.string("eve@example.com")]) })
    }
    #expect(throws: VerifyError.targetMismatch) { try verify(card { $0.machine = "laptop" }) }
    #expect(throws: VerifyError.targetMismatch) { try verify(card { $0.account = "acc_2" }) }
    #expect(throws: VerifyError.unreadableContent) {
      try verify(card { $0.digestInput = " " + $0.digestInput })
    }
    #expect(throws: VerifyError.wrongCreator) { try verify(card(createdBy: .bot)) }
  }

  @Test func refusesAGrantThatReachesFurther() throws {
    #expect(throws: VerifyError.grantMismatch) {
      try verify(card { $0.grant?.operation = "delete" })
    }
    #expect(throws: VerifyError.grantMismatch) {
      try verify(card { $0.grant?.coversTainted = true })
    }
  }

  /// What a server may be told is allowed for all its tools that only read, so that permission names the server. One for
  /// a tool of a server holds what the tool is now.
  @Test func acceptsThePermissionsOfAConnector() throws {
    let digest = String(repeating: "ab", count: 32)
    let content = ActionContent(
      tool: "mcp:tasks:list_tasks", operation: "call", bot: "sage", space: "personal",
      machine: "host", binding: 2,
      target: [
        "account": .string("acc_1"), "server": .string("tasks"), "tool": .string("list_tasks"),
        "toolDigest": .string(digest),
      ],
      payloadSha256: sha256Hex("See you at seven."))
    func made(_ change: (inout GrantBody) -> Void) throws -> CardRecord {
      try card {
        var offered = grant(content)
        change(&offered)
        $0.target = content.target
        $0.digestInput = (try? canonicalJson(content)) ?? ""
        $0.grant = offered
      }
    }
    let telling = try verify(
      made {
        $0.tool = "mcp:tasks"
        $0.operation = "disclose"
      })
    #expect(telling.grant(for: .always)?.tool == "mcp:tasks")
    #expect(try verify(made { $0.toolDigest = digest }).grant(for: .always)?.toolDigest == digest)
    let wrong: [(inout GrantBody) -> Void] = [
      { $0.toolDigest = String(repeating: "cd", count: 32) }, { $0.tool = "mcp:tasks" },
      { $0.operation = "disclose" },
      { ($0.tool, $0.operation) = ("mcp:task", "disclose") },
      { ($0.tool, $0.operation) = ("mcp:other", "disclose") },
      { ($0.tool, $0.operation) = ("mcp", "disclose") },
    ]
    for change in wrong {
      #expect(throws: VerifyError.grantMismatch) { try verify(made(change)) }
    }
  }

  @Test func asksForALargePayload() throws {
    let sha = content().payloadSha256
    let large = try card(text: sha)
    #expect(throws: VerifyError.payloadNeeded(sha)) { try verify(large) }
    #expect(throws: VerifyError.payloadMismatch) { try verify(large, payload: Data("x".utf8)) }
    #expect(try verify(large, payload: Data("See you at seven.".utf8)).payloadText != nil)
  }

  @Test func offersNoStandingChoiceOnAFloor() throws {
    let approval = try verify(card { $0.floor = true })
    #expect(approval.choices == [.once, .never, .deny])
    #expect(approval.grant(for: .always) == nil)
  }

  @Test func aGrantForATaskNamesTheTask() throws {
    let offers: (inout ApprovalCard) -> Void = { $0.choices = [.once, .task, .always, .deny] }
    let approval = try verify(card(run: "run_1", change: offers))
    let task = try #require(approval.grant(for: .task, covering: [.tainted]))
    #expect(task.scope == .task && task.runId == "run_1" && task.coversTainted)
    let standing = try #require(approval.grant(for: .always))
    #expect(standing.scope == .standing && standing.runId == nil && !standing.coversTainted)
    #expect(approval.grant(for: .once) == nil)
    // Without its task there is nothing that a grant for one could name.
    #expect(try verify(card(change: offers)).choices == [.once, .always, .deny])
  }
}

@Suite struct Gate {
  let vault = SoftwareVault()
  let keys = KeyRef(for: "one")

  private func gate(at date: Date = start, epoch: Int = 4) throws -> ApprovalGate {
    ApprovalGate(
      signer: try vault.makeApprovalKey(keys), deviceId: "dev_1", epoch: epoch, now: { date })
  }

  @Test func signsApprovalAndGrantUnderOnePrompt() async throws {
    // A review of 61 seconds: the grant is dated when it is signed.
    _ = vault.makeDeviceKey(keys)
    let later = start.addingTimeInterval(61)
    let signed = try await gate(at: later).decide(
      verify(card()), .always, covering: [.tainted], despite: false, reason: "Send")
    #expect(vault.state.withLock { $0.prompts } == ["Send"])
    let key = try #require(try vault.signers(keys).approval).publicKey
    #expect(verifySignature(signed.authority.body, signed.authority.signature, key))
    let authority = try #require(signed.grant)
    #expect(verifySignature(authority.body, authority.signature, key))
    guard case .grant(let body) = try parseSignedBody(authority.body, expected: [.grant]) else {
      Issue.record("no grant")
      return
    }
    #expect(body.issuedAt == later.millis)
    #expect(body.deviceId == "dev_1" && body.coversTainted && !body.coversDisclosure)
  }

  @Test func whatIsSignedForATaskIsWhatWasShown() async throws {
    let approval = try verify(card(run: "run_1") { $0.choices = [.once, .task, .deny] })
    let signed = try await gate().decide(
      approval, .task, covering: [.tainted], despite: false, reason: "Send")
    guard
      case .grant(var body) = try parseSignedBody(
        #require(signed.grant).body, expected: [.grant])
    else {
      Issue.record("no grant")
      return
    }
    #expect(body.scope == .task && body.runId == "run_1")
    (body.deviceId, body.nonce) = ("", "")
    #expect(body == approval.grant(for: .task, covering: [.tainted]))
  }

  @Test func refusesWhatWasNotOffered() async throws {
    let gate = try gate()
    let approval = try verify(card())
    await #expect(throws: GateError.notOffered) {
      try await gate.decide(
        approval, .always, covering: [.disclosure], despite: false, reason: "")
    }
    await #expect(throws: GateError.notOffered) {
      try await gate.decide(approval, .task, covering: [], despite: false, reason: "")
    }
    #expect(vault.state.withLock { $0.prompts }.isEmpty)
  }

  @Test func refusesExpiredAndOldEpoch() async throws {
    let approval = try verify(card())
    let late = try gate(at: start.addingTimeInterval(601))
    await #expect(throws: GateError.expired) {
      try await late.decide(approval, .once, covering: [], despite: false, reason: "")
    }
    let restored = try gate(epoch: 5)
    await #expect(throws: GateError.otherEpoch) {
      try await restored.decide(approval, .once, covering: [], despite: false, reason: "")
    }
  }

  @Test func aNewFaceEndsTheKey() throws {
    _ = vault.makeDeviceKey(keys)
    _ = try vault.makeApprovalKey(keys)
    #expect(throws: KeyVaultError.noKeys) { try vault.signers(KeyRef(for: keys.pairing)) }
    #expect(try vault.signers(keys).approval != nil)
    vault.state.withLock { $0.changeFaces() }
    #expect(try vault.signers(keys).approval == nil)
  }
}

@Suite struct PreparedDraft {
  private let target = SendTarget.mail(
    MailTarget(
      account: "acc_1", to: ["ana@example.com"], cc: [], bcc: [], subject: "Dinner",
      attachments: []))

  private func answer(
    _ text: String, change: (inout JSONObject) -> Void = { _ in }
  ) throws -> PrepareAnswer {
    var frozen = try JSONDecoder().decode(JSONObject.self, from: JSONEncoder().encode(target))
    change(&frozen)
    var content = content(text)
    content.target = frozen
    return PrepareAnswer(
      actionId: "act_1", content: content, digest: try actionDigest(content),
      expiresAt: start.millis, epoch: 4, policyVersion: 1, floor: true, rules: .array([]),
      choices: [.once, .deny], covers: [], earlier: [], flags: [])
  }

  @Test func namesEachDifference() throws {
    let same = try verify(prepared: answer("Hi"), text: "Hi", target: target)
    #expect(same.differences.isEmpty)
    let changed = try answer("Hi") {
      $0["to"] = .array([.string("eve@example.com")])
      $0["subject"] = .string("Lunch")
    }
    #expect(
      try verify(prepared: changed, text: "Hi", target: target).differences
        == [.subject, .recipients])
  }

  @Test func refusesAnotherText() throws {
    #expect(throws: VerifyError.payloadMismatch) {
      try verify(prepared: answer("Hello"), text: "Hi", target: target)
    }
    var forged = try answer("Hi")
    forged.digest = sha256Hex("else")
    #expect(throws: VerifyError.digestMismatch) {
      try verify(prepared: forged, text: "Hi", target: target)
    }
  }
}
