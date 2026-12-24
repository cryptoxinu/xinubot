import Foundation
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

private let name = "*/*/mail.send"
private let day = 24 * 60 * 60 * 1000

private struct PolicyCase {
  let host: TestHost
  let phone = TestDevice("0")
  let now = Date(timeIntervalSince1970: 1_800_000_000)

  init() throws {
    host = try TestHost()
    try host.add(phone)
  }
  var rules: PolicyRules { host.service.policy }

  /// A change of the policy as the owner signs it on the phone.
  func rule(
    _ value: JSONValue, version: Int, epoch: Int = 7, kind: PolicyRule.Kind = .thingSetting,
    key: String = name, diff: String? = nil, signer: TestDevice? = nil,
    spoil: (inout PolicyRule) -> Void = { _ in }
  ) throws -> PolicyRule {
    let signer = signer ?? phone
    let shown = value == .null ? "not set" : try canonicalJson(value)
    let diff = diff ?? "\(kind.rawValue) \(key): not set -> \(shown) (loosens)"
    let body = try canonicalJson(
      OwnerPolicy(
        expiresAt: now.millis + 60_000, epoch: epoch, deviceId: signer.id, nonce: "n\(version)",
        pendingId: "prp_1", diffDigest: sha256Hex(diff), policyVersion: version))
    var rule = PolicyRule(
      kind: kind, key: key, value: value,
      signed: .init(
        body: body, keyId: signer.approveId, signature: try signature(body, signer.approve)),
      diff: diff)
    spoil(&rule)
    return rule
  }

  func limit(_ ceiling: Int, at: Int, key: String = "day", runId: String? = nil) throws
    -> PolicyRule
  {
    let body = try canonicalJson(
      OwnerLimit(
        expiresAt: at, epoch: 7, deviceId: phone.id, nonce: "l\(at)",
        limit: runId == nil ? key : "run", runId: runId, ceilingMicro: ceiling))
    return PolicyRule(
      kind: .limit, key: runId.map { "run:\($0)" } ?? key,
      value: .object(["ceilingMicro": .integer(Int64(ceiling))]),
      signed: .init(
        body: body, keyId: phone.approveId, signature: try signature(body, phone.approve)))
  }

  /// The setting of a skill that stood on the card of a proposal: its body names no version.
  func proposal(_ text: String, at: Int) throws -> PolicyRule {
    let key = "skill:shared/notes"
    let value = JSONValue.object(["enabled": .bool(true), "digest": .string(text)])
    let diff = "\(text)\nthing_setting \(key): not set -> \(try canonicalJson(value))"
    let body = try canonicalJson(
      OwnerProposal(
        expiresAt: at, epoch: 7, deviceId: phone.id, nonce: "p\(at)", proposalId: "prp_\(text)",
        diffDigest: sha256Hex(diff), confirmReplace: false))
    return PolicyRule(
      kind: .thingSetting, key: key, value: value,
      signed: .init(
        body: body, keyId: phone.approveId, signature: try signature(body, phone.approve)),
      diff: diff)
  }

  func seen(_ rule: PolicyRule) throws -> PolicyVerdict.Verdict { try rules.seen(rule, now: now) }
}

@Suite("policy-rules") struct PolicyTests {
  @Test func theNewestCountsAndAnOlderOneIsRefused() throws {
    let c = try PolicyCase()
    let (allow, block) = (
      try c.rule(.string("allow"), version: 3), try c.rule(.string("block"), version: 5)
    )
    #expect(try c.seen(allow) == .current)
    #expect(try c.seen(block) == .current)
    #expect(try c.seen(block) == .current)
    #expect(try c.seen(allow) == .old)
    let known = c.rules.known
    #expect(known.rules.count == 1)
    #expect(known.rules.first?.revision == 6)
    #expect(known.rules.first?.digest == sha256Hex(block.signed.body))
    #expect(known.rules.first?.removed == false)
  }

  @Test func whatTheOwnerTookAwayDoesNotComeBack() throws {
    let c = try PolicyCase()
    let allow = try c.rule(.string("allow"), version: 3)
    #expect(try c.seen(allow) == .current)
    #expect(try c.seen(c.rule(.null, version: 4)) == .current)
    #expect(try c.seen(allow) == .old)
    #expect(c.rules.known.rules.first?.removed == true)
  }

  @Test func itOutlivesTheAppAndAFailedWriteCountsForNothing() throws {
    let c = try PolicyCase()
    let (allow, block) = (
      try c.rule(.string("allow"), version: 3), try c.rule(.string("block"), version: 5)
    )
    #expect(try c.seen(allow) == .current)
    c.host.storage.fails.withLock { $0 = true }
    #expect(code { try c.seen(block) } == .toolFailed)
    #expect(c.rules.known.rules.first?.revision == 4)
    c.host.storage.fails.withLock { $0 = false }
    #expect(try c.seen(block) == .current)
    let again = PolicyRules(state: try StateBox(storage: c.host.storage))
    #expect(try again.seen(allow, now: c.now) == .old)
  }

  @Test func onlyWhatTheOwnerSignedIsTaken() throws {
    let c = try PolicyCase()
    let stranger = TestDevice("9")
    let cases: [PolicyRule] = [
      try c.rule(.string("allow"), version: 1, signer: stranger),
      try c.rule(.string("block"), version: 1) { $0.value = .string("allow") },
      try c.rule(.string("allow"), version: 1) { $0.key = "*/*/other.send" },
      try c.rule(.string("allow"), version: 1) { $0.diff = "thing_setting \(name): x -> \"allow\"" },
      try c.rule(.string("allow"), version: 1) { $0.diff = nil },
      try c.rule(.string("allow"), version: 1) { $0.signed.signature = "AA" },
      try c.rule(.string("allow"), version: 1, kind: .limit, key: "day"),
      try c.rule(.string("allow"), version: 1, epoch: 6),
      // An epoch that no restore can have given yet would shut out everything signed after it.
      try c.rule(.string("allow"), version: 1, epoch: Int(c.now.timeIntervalSince1970) + 2 * 86_400),
      try c.limit(5, at: 1) { $0.value = .object(["ceilingMicro": .integer(6)]) },
    ]
    for (n, rule) in cases.enumerated() { #expect(try c.seen(rule) == .refused, "\(n)") }
    #expect(c.rules.known.rules.isEmpty)
  }

  @Test func aKeyThatHasEndedRaisesNothing() throws {
    let c = try PolicyCase()
    try c.host.service.enrolment.keyRetired(c.phone.approveId, activates: nil)
    #expect(try c.seen(c.rule(.string("allow"), version: 9)) == .refused)
    #expect(c.rules.known.keys == [c.phone.approveId])
  }

  /// The database of before a restore counts its versions from lower on, but the restore has raised the epoch.
  @Test func afterARestoreWhatTheOwnerSignsNowIsTheNewest() throws {
    let c = try PolicyCase()
    #expect(try c.seen(c.rule(.string("block"), version: 50)) == .current)
    let restored = Int(c.now.timeIntervalSince1970)
    let fresh = try c.rule(.string("allow"), version: 2, epoch: restored)
    #expect(try c.seen(fresh) == .current)
    #expect(try c.seen(c.rule(.string("allow"), version: 60)) == .old)
    // Only the owner at this Mac changes the epoch by which approvals and grants count here.
    #expect(c.host.state.now.epoch == 7)
  }

  @Test func aLimitGoesByTheTimeOfItsSignature() throws {
    let c = try PolicyCase()
    let (high, low) = (
      try c.limit(50, at: c.now.millis), try c.limit(10, at: c.now.millis + 1)
    )
    #expect(try c.seen(high) == .current)
    #expect(try c.seen(low) == .current)
    #expect(try c.seen(high) == .old)
  }

  @Test func aRaiseForOneRunIsForgottenWithTheRun() throws {
    let c = try PolicyCase()
    let raise = try c.limit(50, at: c.now.millis, runId: "run_1")
    #expect(try c.seen(raise) == .current)
    #expect(c.rules.known.rules.map(\.key) == ["run:run_1"])
    let late = c.now.addingTimeInterval(31 * 86_400)
    try c.rules.prune(now: late)
    #expect(c.rules.known.rules.isEmpty)
    #expect(try c.rules.seen(raise, now: late) == .refused)
  }

  /// A proposal names no version of the policy. One that was signed just now comes after all before it, once.
  @Test func aProposalBeginsAnewButNeverTwice() throws {
    let c = try PolicyCase()
    let soon = c.now.millis + 60_000
    let (first, second) = (try c.proposal("a", at: soon), try c.proposal("b", at: soon + 1))
    #expect(try c.seen(first) == .current)
    #expect(try c.seen(second) == .current)
    #expect(try c.seen(first) == .old)
    let change = try c.rule(.null, version: 8, key: first.key)
    #expect(try c.seen(change) == .current)
    #expect(try c.seen(second) == .old)
    // One that nobody told of in its time could be of any day before.
    #expect(try c.seen(c.proposal("c", at: c.now.millis - 2 * day)) == .old)
    #expect(try c.seen(c.proposal("d", at: soon)) == .current)
    #expect(try c.seen(change) == .old)
  }

  @Test func aNewBotComesByOneApproval() throws {
    let c = try PolicyCase()
    let text = "A new bot: ada\nbot_permission ada.spaces: not set -> [\"work\"]"
    let action = ActionContent(
      tool: "bot_admin", operation: "create", bot: "primary", space: "work", machine: "host",
      binding: 0, target: [:], payloadSha256: sha256Hex(text))
    func rule(_ action: ActionContent, _ said: String, _ key: String = "ada.spaces") throws
      -> PolicyRule
    {
      let body = try canonicalJson(
        ApprovalBody(
          actionId: "act_1", digest: try actionDigest(action), decision: .once,
          expiresAt: c.now.millis, epoch: 7, policyVersion: 0, deviceId: c.phone.id, nonce: "n"))
      return PolicyRule(
        kind: .botPermission, key: key, value: .array([.string("work")]),
        signed: .init(
          body: body, keyId: c.phone.approveId, signature: try signature(body, c.phone.approve)),
        diff: said, action: action)
    }
    var other = action
    other.operation = "rename"
    #expect(try c.seen(rule(other, text)) == .refused)
    #expect(try c.seen(rule(action, text + " ")) == .refused)
    #expect(try c.seen(rule(action, text)) == .current)
  }

  @Test func aLineIsComparedByItsBytes() throws {
    let c = try PolicyCase()
    // One character in two spellings, and a line break that Swift takes for one character with the one before it.
    let diff = "thing_setting caf\u{e9}: not set -> \"allow\"\r\nmore"
    #expect(try c.seen(c.rule(.string("allow"), version: 1, key: "cafe\u{301}", diff: diff)) == .refused)
    let plain = "thing_setting k: not set -> \"allow\"\nthing_setting l: not set -> true"
    #expect(try c.seen(c.rule(.bool(true), version: 1, key: "l", diff: plain)) == .current)
  }

  @Test func theDaemonIsToldWhatHasEnded() throws {
    let c = try PolicyCase()
    let laptop = TestDevice("5")
    try c.host.add(laptop, kind: "mac")
    try c.host.service.enrolment.deviceRevoked(laptop.id, keyIds: [laptop.approveId])
    try c.host.service.enrolment.grantRevoked("grt_1")
    let known = c.rules.known
    #expect(known.grants == ["grt_1"])
    #expect(known.devices == [laptop.id])
    #expect(known.keys == [laptop.approveId])
  }

  @Test func aStateFromBeforeTheRulesIsStillRead() throws {
    let c = try PolicyCase()
    let data = try #require(c.host.storage.data.withLock { $0 })
    #expect(!String(decoding: data, as: UTF8.self).contains("policyRules"))
    #expect(try PolicyRules(state: StateBox(storage: c.host.storage)).known.rules.isEmpty)
  }
}

extension PolicyCase {
  fileprivate func limit(_ ceiling: Int, at: Int, spoil: (inout PolicyRule) -> Void) throws
    -> PolicyRule
  {
    var rule = try limit(ceiling, at: at)
    spoil(&rule)
    return rule
  }
}
