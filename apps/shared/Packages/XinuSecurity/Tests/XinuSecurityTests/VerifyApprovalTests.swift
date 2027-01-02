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

/// The everyday sheet: one term that was signed before, and the one that answers this question.
private func sheet(
  _ new: GrantBody? = nil, change: (inout MandateOffer) -> Void = { _ in }
) throws -> MandateOffer {
  var before = grant(content())
  (before.grantId, before.mandateId, before.epoch) = ("grt_0", "man_1", 3)
  (before.operation, before.coversTainted) = ("archive", true)
  var fresh = new ?? grant(content())
  fresh.mandateId = "man_1"
  let digest = sha256Hex(try canonicalJson(before))
  var offer = MandateOffer(
    pendingId: "prp_1", why: .fromNowOn, baseRevision: 1,
    sheet: MandateBody(
      expiresAt: start.millis, epoch: 4, deviceId: "", nonce: "", pendingId: "prp_1",
      mandateId: "man_1", version: 1, baseRevision: 1, bot: "sage", space: "personal",
      everyday: true, purpose: "What Sage may do", purposeBy: .owner, grants: [digest, ""],
      reach: MandateReach(uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0),
      balance: MandateBalance(modelDayMicro: 1, modelMonthMicro: 2), report: .brief, awayDays: 3,
      notAfter: start.millis + 1_000_000),
    terms: [
      MandateTerm(grant: before, digest: digest), MandateTerm(grant: fresh, switches: [.tainted]),
    ], changes: [], bounds: [])
  change(&offer)
  return offer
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
    covers: [.tainted], selection: try sheet())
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

  @Test func refusesASheetThatDoesNotHoldItsTerms() throws {
    let forged: [(inout MandateOffer) -> Void] = [
      { $0.pendingId = "prp_2" }, { $0.baseRevision = 2 }, { $0.terms.removeLast() },
      { $0.terms[0].grant.notAfter += 1 }, { $0.terms[0].digest = sha256Hex("x") },
      { $0.sheet.grants[0] = sha256Hex("x") }, { $0.terms[1].grant.mandateId = "man_2" },
      { $0.terms[1].grant.bot = "other" }, { $0.terms[1].grant.space = "work" },
      { $0.terms[1].grant.epoch = 3 }, { $0.terms[1].grant.grantId = "grt_0" },
      { $0.terms[1].grant.coversDisclosure = true }, { $0.terms[1].grant.scope = .task },
      {
        $0.terms = []
        $0.sheet.grants = []
      },
    ]
    for (index, change) in forged.enumerated() {
      let offer = try sheet(change: change)
      #expect(throws: VerifyError.sheetMismatch, "\(index)") {
        try verify(card { $0.selection = offer })
      }
    }
    // One that holds together and is of another bot, or does not answer the question.
    var other = grant(content())
    other.operation = "label"
    let wrong = try sheet(other)
    #expect(throws: VerifyError.sheetMismatch) { try verify(card { $0.selection = wrong }) }
    // Work under a mandate has the change on that sheet (MA-2).
    let work = try sheet { $0.sheet.everyday = false }
    #expect(try verify(card { $0.selection = work }).term?.grant.mandateId == "man_1")
    // Without a sheet, or with a full one, "from now on" is not offered.
    #expect(try !verify(card { $0.selection = nil }).choices.contains(.always))
    let full = try verify(
      card {
        $0.selection = wrong
        $0.choices = [.once, .deny]
      })
    #expect(full.choices == [.once, .deny] && full.selection != nil)
  }

  @Test func onlyTheEngineDrawsSheets() throws {
    let offer = try sheet { $0.sheet.everyday = false }
    func card(_ by: CardFields.CreatedBy, _ offers: [MandateOffer]) -> CardRecord {
      CardRecord(
        id: "crd_1", threadId: "thr_1", state: .open, createdBy: by,
        body: .mandate(MandateCard(offers: offers)))
    }
    #expect(try verify(mandates: card(.engine, [offer])).map(\.id) == ["prp_1"])
    #expect(throws: VerifyError.wrongCreator) { try verify(mandates: card(.bot, [offer])) }
    #expect(throws: VerifyError.notASheet) { try verify(mandates: card(.engine, [])) }
    #expect(throws: VerifyError.sheetMismatch) {
      try verify(mandates: card(.engine, [offer, offer]))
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
    /// The same for the task and, as a term of the sheet, from now on.
    func made(
      _ change: (inout GrantBody) -> Void, term: ((inout GrantBody) -> Void)? = nil
    ) throws -> CardRecord {
      var (offered, fresh) = (grant(content), grant(content))
      change(&offered)
      if let term { term(&fresh) } else { change(&fresh) }
      let selection = try sheet(fresh)
      let text = try canonicalJson(content)
      return try card(run: "run_1") {
        $0.choices = [.once, .task, .always, .deny]
        $0.target = content.target
        $0.digestInput = text
        $0.grant = offered
        $0.selection = selection
      }
    }
    let telling = try verify(
      made {
        $0.tool = "mcp:tasks"
        $0.operation = "disclose"
      })
    let exact = try verify(made { $0.toolDigest = digest })
    for choice in [ApprovalDecision.task, .always] {
      #expect(telling.grant(for: choice)?.tool == "mcp:tasks")
      #expect(telling.grant(for: choice)?.operation == "disclose")
      #expect(exact.grant(for: choice)?.toolDigest == digest)
    }
    // Nobody counts what a server is told, so that term offers no number.
    let numbers = [telling, exact].map { shown in
      shown.term.map { shown.selection?.takesNumber(on: $0) == true }
    }
    #expect(numbers == [false, true])
    let wrong: [(inout GrantBody) -> Void] = [
      { $0.toolDigest = String(repeating: "cd", count: 32) }, { $0.tool = "mcp:tasks" },
      { $0.operation = "disclose" },
      { ($0.tool, $0.operation) = ("mcp:task", "disclose") },
      { ($0.tool, $0.operation) = ("mcp:other", "disclose") },
      { ($0.tool, $0.operation) = ("mcp", "disclose") },
    ]
    for change in wrong {
      #expect(throws: VerifyError.grantMismatch) { try verify(made(change)) }
      // A term of the sheet that is about something else does not answer this question.
      let other = try made({ $0.toolDigest = digest }, term: change)
      #expect(throws: VerifyError.sheetMismatch) { try verify(other) }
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

  @Test func aTextOrderSignsOnlyTheNamedWork() async throws {
    _ = vault.makeDeviceKey(keys)
    let gate = try gate()
    let order = TextWorkOrder(
      orderId: "one", workId: "run_1", revision: 1, messageId: "msg_1",
      workDigest: sha256Hex("Send the time"), scope: .once, bot: "sage", space: "personal",
      account: "home", binding: 1, chat: "chat_1", participants: ["one@example.org"],
      group: false, purpose: "Send the time", exactSha256: sha256Hex("Ten"),
      perRun: 1, perDay: 1, issuedAt: start.millis, expiresAt: start.millis + 60_000,
      epoch: 4, deviceId: "dev_1", exactText: "Ten")
    let signed = try await gate.signText(order)
    let key = try #require(try vault.signers(keys).approval).publicKey
    let canonical = try canonicalJson(order)
    #expect(signed.body == canonical)
    #expect(verifySignature(signed.body, signed.signature, key))
    var changed = order
    changed.participants = ["two@example.org"]
    let other = try canonicalJson(changed)
    #expect(!verifySignature(other, signed.signature, key))
    changed = order
    changed.exactText = nil
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed.exactText = "Eleven"
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed.exactSha256 = nil
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed = order
    changed.deviceId = "dev_2"
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed = order
    changed.epoch += 1
    await #expect(throws: GateError.otherEpoch) { try await gate.signText(changed) }
    changed = order
    changed.perDay = 2
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed = order
    changed.ownId = "own_1"
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed = order
    changed.expiresAt = start.millis
    await #expect(throws: GateError.expired) { try await gate.signText(changed) }
    changed = order
    changed.scope = .routine
    changed.destinations = [
      TextWorkDestination(
        account: "home", binding: 1, chat: "chat_1", participants: order.participants, group: false),
      TextWorkDestination(
        account: "home", binding: 1, chat: "chat_2", participants: ["two@example.org"], group: false
      ),
    ]
    changed.perRun = 2
    changed.perDay = 4
    changed.total = 40
    changed.timeZone = "Europe/Paris"
    changed.schedule = "Every day at 8 am and 6 pm"
    changed.expiresAt = start.millis + 180 * 86_400_000
    for missing in [nil, "", " "] {
      changed.ownId = missing
      await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    }
    changed.ownId = "own_1"
    let routine = try await gate.signText(changed)
    #expect(verifySignature(routine.body, routine.signature, key))
    let all = try JSONDecoder().decode(TextWorkOrder.self, from: Data(routine.body.utf8))
    #expect(all == changed && all.ownId == "own_1")
    changed.ownId = "own_2"
    let madeAgain = try canonicalJson(changed)
    #expect(!verifySignature(madeAgain, routine.signature, key))
    changed = all
    changed.participants = ["other@example.org"]
    await #expect(throws: GateError.notOffered) { try await gate.signText(changed) }
    changed = all
    changed.expiresAt += 1
    await #expect(throws: GateError.expired) { try await gate.signText(changed) }
    #expect(vault.state.withLock { $0.prompts.count } == 2)
  }

  private func gate(at date: Date = start, epoch: Int = 4) throws -> ApprovalGate {
    ApprovalGate(
      signer: try vault.makeApprovalKey(keys), deviceId: "dev_1", epoch: epoch, now: { date })
  }

  /// The new terms and the sheet that names them, in the order in which they were shown.
  private func holds(
    _ selection: MandateSelection, _ offer: MandateOffer, by key: String
  ) throws -> (sheet: MandateBody, terms: [GrantBody]) {
    #expect(verifySignature(selection.sheet.body, selection.sheet.signature, key))
    let terms = try selection.terms.map { term -> GrantBody in
      #expect(verifySignature(term.body, term.signature, key))
      guard case .grant(let body) = try parseSignedBody(term.body, expected: [.grant]) else {
        throw VerifyError.grantMismatch
      }
      return body
    }
    guard
      case .owner(.mandate(let sheet)) = try parseSignedBody(
        selection.sheet.body, expected: [.mandate])
    else { throw VerifyError.notASheet }
    var signed = selection.terms.map { sha256Hex($0.body) }[...]
    #expect(sheet.grants == offer.terms.map { $0.digest ?? signed.removeFirst() })
    #expect(signed.isEmpty && selection.pendingId == offer.pendingId)
    return (sheet, terms)
  }

  @Test func signsApprovalAndSheetUnderOnePrompt() async throws {
    // A review of 61 seconds: the grant is dated when it is signed.
    _ = vault.makeDeviceKey(keys)
    let later = start.addingTimeInterval(61)
    let signed = try await gate(at: later).decide(
      verify(card()), .always, covering: [.tainted], despite: false, reason: "Send")
    #expect(vault.state.withLock { $0.prompts } == ["Send"])
    let key = try #require(try vault.signers(keys).approval).publicKey
    #expect(verifySignature(signed.authority.body, signed.authority.signature, key))
    #expect(signed.grant == nil)
    let (sheet, terms) = try holds(#require(signed.selection), self.sheet(), by: key)
    #expect(terms.count == 1 && terms[0].issuedAt == later.millis)
    #expect(terms[0].deviceId == "dev_1" && terms[0].coversTainted && !terms[0].coversDisclosure)
    #expect(sheet.deviceId == "dev_1" && sheet.expiresAt == later.millis + 300_000)
    #expect(Set([sheet.nonce, terms[0].nonce]).count == 2)
  }

  private func sheet() throws -> MandateOffer { try XinuSecurityTests.sheet() }

  @Test func signsEverySheetOfACardUnderOnePrompt() async throws {
    _ = vault.makeDeviceKey(keys)
    let offers = try ["a", "b"].map { name in
      try XinuSecurityTests.sheet {
        ($0.pendingId, $0.sheet.pendingId) = (name, name)
        $0.terms[1].grant.grantId = "grt_\(name)"
      }
    }
    let sheets = try offers.map { try verify($0) }
    let signed = try await gate().select(sheets, covering: ["grt_b": [.tainted]], reason: "Allow")
    #expect(vault.state.withLock { $0.prompts } == ["Allow"])
    let key = try #require(try vault.signers(keys).approval).publicKey
    #expect(signed.count == 2)
    #expect(try !holds(signed[0], offers[0], by: key).terms[0].coversTainted)
    #expect(try holds(signed[1], offers[1], by: key).terms[0].coversTainted)
    // More than was offered, no sheet at all, and one from before a restore.
    await #expect(throws: GateError.notOffered) {
      try await gate().select(sheets, covering: ["grt_a": [.disclosure]], reason: "")
    }
    await #expect(throws: GateError.notOffered) {
      try await gate().select([], covering: [:], reason: "")
    }
    await #expect(throws: GateError.otherEpoch) {
      try await gate(epoch: 5).select(sheets, covering: [:], reason: "")
    }
    #expect(vault.state.withLock { $0.prompts.count } == 1)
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

  /// The Enclave no longer opens anything with a key of the faces of before, so the vault gets a new one beside the new
  /// approval key, and the owner lets that one in.
  @Test func aNewApprovalKeyBringsANewKeyForTheVault() async throws {
    _ = vault.makeDeviceKey(keys)
    _ = try vault.makeApprovalKey(keys)
    let before = try vault.vaultKey(keys)
    #expect(try vault.vaultKey(keys) == before)
    vault.state.withLock { $0.changeFaces() }
    #expect(throws: KeyVaultError.approvalKeyDead) { try vault.vaultKey(keys) }
    _ = try vault.makeApprovalKey(keys)
    await #expect(throws: KeyVaultError.noKeys) {
      _ = try await vault.ask(keys, for: .open, reason: "Show it")
    }
    #expect(try vault.vaultKey(keys) != before)
    vault.destroyApproval(keys)
    #expect(vault.state.withLock { $0.opening.isEmpty })
  }

  /// A closed lid ends no key: the vault stays shut until the sensor is back, and then opens with the same one.
  @Test func aRestingSensorKeepsTheKeyOfTheVault() throws {
    _ = try vault.makeApprovalKey(keys)
    let key = try vault.vaultKey(keys)
    vault.state.withLock { $0.isResting = true }
    #expect(throws: KeyVaultError.sensorResting) { try vault.vaultKey(keys) }
    vault.state.withLock { $0.isResting = false }
    #expect(try vault.vaultKey(keys) == key)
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
    content.tool = "draft_message"
    content.target = frozen
    return PrepareAnswer(
      actionId: "act_1", content: content, text: text, digest: try actionDigest(content),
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

  @Test func namesAnotherSender() throws {
    let changed = try answer("Hi") {
      $0["from"] = .object(["address": .string("other@example.com")])
    }
    #expect(
      try verify(prepared: changed, text: "Hi", target: target).differences == [.account])
  }

  @Test func theAnswerAndDigestBothMatchTheWholeEditorInBytes() throws {
    let text = "Café"
    let block = "Robin Vale"
    var prepared = try answer("\(text)\n\n\(block)")
    let whole = try verify(prepared: prepared, text: text, signature: block, target: target)
    #expect(whole.approval.payloadText == prepared.text)
    prepared.text = "Cafe\u{301}\n\nRobin Vale"
    #expect(throws: VerifyError.payloadMismatch) {
      try verify(prepared: prepared, text: text, signature: block, target: target)
    }
    prepared.text = "\(text)\n\n\(block) and more"
    #expect(throws: VerifyError.payloadMismatch) {
      try verify(prepared: prepared, text: text, signature: block, target: target)
    }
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
