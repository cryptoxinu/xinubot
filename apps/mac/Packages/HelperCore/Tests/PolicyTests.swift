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
  @Test func aRuleOfADeviceThatTheOwnerIsAskedAboutIsNone() throws {
    let c = try PolicyCase()
    let mac = TestDevice("5")
    try c.host.add(mac, kind: "mac")
    try c.host.state.change { $0.devices[mac.id]?.asked = true }
    let rule = try c.rule(.string("allow"), version: 1, signer: mac)
    #expect(try c.rules.seen(rule, now: c.now) == .refused)
    #expect(c.rules.known.rules.isEmpty)
    try c.host.service.enrolment.deviceVouched(mac.id)
    #expect(try c.rules.seen(rule, now: c.now) == .current)
  }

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
      try c.rule(.string("allow"), version: 1) {
        $0.diff = "thing_setting \(name): x -> \"allow\""
      },
      try c.rule(.string("allow"), version: 1) { $0.diff = nil },
      try c.rule(.string("allow"), version: 1) { $0.signed.signature = "AA" },
      try c.rule(.string("allow"), version: 1, kind: .limit, key: "day"),
      try c.rule(.string("allow"), version: 1, epoch: 6),
      // An epoch that no restore can have given yet would shut out everything signed after it.
      try c.rule(
        .string("allow"), version: 1, epoch: Int(c.now.timeIntervalSince1970) + 2 * 86_400),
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
    let other = try c.rule(.string("allow"), version: 1, key: "cafe\u{301}", diff: diff)
    #expect(try c.seen(other) == .refused)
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
    var old = try JSONDecoder().decode(JSONValue.self, from: data).fields
    // As a version of the app without them writes it.
    #expect(old.removeValue(forKey: "policyRules") != nil)
    c.host.storage.data.withLock { $0 = try? JSONEncoder().encode(JSONValue.object(old)) }
    let known = PolicyRules(state: try StateBox(storage: c.host.storage)).known
    #expect(known.rules.isEmpty)
    #expect(!known.remembers, "it knows keys, so there was a time of which it knows nothing")
    #expect(c.rules.known.remembers)
    #expect(try TestHost().service.policy.known.remembers, "nothing was ever signed here")
  }

  // MARK: Taken away without a signature

  private func closed(_ c: PolicyCase, _ kind: PolicyClosed.Kind, _ key: String) throws
    -> PolicyVerdict.Verdict
  {
    try c.rules.closed(PolicyClosed(kind: kind, key: key), now: c.now)
  }

  @Test func aClosedRuleCountsOnlyWhenItIsSignedAnew() throws {
    let c = try PolicyCase()
    let key = "local_only.work"
    let open = try c.rule(.bool(false), version: 3, key: key)
    #expect(try c.seen(open) == .current)
    #expect(try closed(c, .thingSetting, key) == .current)
    #expect(try c.seen(open) == .old)
    let known = try #require(c.rules.known.rules.first)
    #expect(known.closed == .rule)
    #expect(!known.removed)
    #expect(try c.seen(c.rule(.bool(false), version: 4, key: key)) == .current)
    #expect(c.rules.known.rules.first?.closed == nil)
    // One of which nothing was signed is remembered too, and a removal is no way to open it.
    #expect(try c.seen(c.rule(.null, version: 5, key: key)) == .current)
    #expect(try closed(c, .thingSetting, key) == .current)
    #expect(try closed(c, .thingSetting, "local_only.personal") == .current)
    #expect(c.rules.known.rules.map(\.closed) == [.rule, .rule])
    #expect(c.rules.known.rules.map(\.removed) == [false, false])
  }

  @Test func aBotThatIsGoneTakesAllOfItsRulesAlong() throws {
    let c = try PolicyCase()
    let mode = try c.rule(.string("ask"), version: 1, kind: .botPermission, key: "ada.mode")
    let spaces = try c.rule(
      .array([.string("work")]), version: 2, kind: .botPermission, key: "ada.spaces")
    let other = try c.rule(.string("ask"), version: 3, kind: .botPermission, key: "adam.mode")
    for rule in [mode, spaces, other] { #expect(try c.seen(rule) == .current) }
    #expect(try closed(c, .botPermission, "ada.*") == .current)
    #expect(try c.seen(mode) == .old)
    #expect(try c.seen(spaces) == .old)
    #expect(try c.seen(other) == .current)
    #expect(c.rules.known.rules.map(\.closed) == [.bot, .bot, nil])
    let again = try c.rule(
      .array([.string("work")]), version: 4, kind: .botPermission, key: "ada.spaces")
    #expect(try c.seen(again) == .current)
    #expect(c.rules.known.rules.map(\.closed) == [.bot, nil, nil])
  }

  @Test func aClosedFolderKeepsItsPlace() throws {
    let c = try PolicyCase()
    func folder(_ path: String?) -> PolicyClosed { .init(kind: .folder, key: "fld_1", path: path) }
    // An earlier version told it without, and the first path that is told stays.
    for path in [nil, "/Work/Papers", "/Work/Other", nil] {
      #expect(try c.rules.closed(folder(path), now: c.now) == .current)
    }
    let value = RefusedForGood(tool: "mail", operation: "send", subjectSha256: sha256Hex("x"))
    let never = PolicyClosed(kind: .denial, key: "act_1", value: value, path: "/Work")
    #expect(try c.rules.closed(never, now: c.now) == .current)
    #expect(c.rules.known.closed.map(\.path) == [nil, "/Work/Papers"])
  }

  @Test func aRefusalForGoodStandsUntilTheOwnerTakesItBack() throws {
    let c = try PolicyCase()
    func value(_ id: String) -> RefusedForGood {
      RefusedForGood(
        tool: "mail", operation: "send",
        subjectSha256: sha256Hex("\(id)\n" + #"{"handle":"a@b.example"}"#), bot: "ada")
    }
    func never(_ id: String) throws -> PolicyVerdict.Verdict {
      try c.rules.closed(PolicyClosed(kind: .denial, key: id, value: value(id)), now: c.now)
    }
    #expect(try never("act_1") == .current)
    #expect(try closed(c, .folder, "fld_1") == .current)
    #expect(try closed(c, .denial, "act_2") == .refused, "nobody could say what it refuses")
    #expect(c.rules.known.closed.map(\.key) == ["act_1", "fld_1"])
    #expect(c.rules.known.closed.first?.value == value("act_1"))
    let words =
      #"No longer "Never": ada may ask again for mail.send to {"handle":"a@b.example"} (loosens)"#
    #expect(
      try c.seen(c.rule(.null, version: 1, kind: .denial, key: "act_1", diff: words + "!"))
        == .refused)
    let back = try c.rule(.null, version: 1, kind: .denial, key: "act_1", diff: words)
    #expect(try c.seen(back) == .current)
    #expect(c.rules.known.closed.map(\.key) == ["fld_1"])
    // The same words, signed before the owner said it anew.
    let late = c.now.addingTimeInterval(120)
    _ = try c.rules.closed(
      PolicyClosed(kind: .denial, key: "act_3", value: value("act_3")), now: late)
    let again = try c.rule(.null, version: 1, kind: .denial, key: "act_3", diff: words)
    #expect(try c.rules.seen(again, now: late) == .refused)
    // Only a digest is kept, so a purge of the daemon leaves nobody's name behind.
    #expect(!String(describing: c.host.state.now).contains("b.example"))
  }

  /// Each is judged after those before it, as if it had come alone, and all of them are one write.
  @Test func manyAreToldInOneStep() throws {
    let (c, alone) = (try PolicyCase(), try PolicyCase())
    let key = "local_only.work"
    func all(_ c: PolicyCase) throws -> [ToldRule] {
      [
        ToldRule(seen: try c.rule(.bool(false), version: 3, key: key)),
        ToldRule(closed: PolicyClosed(kind: .thingSetting, key: key)),
        ToldRule(seen: try c.rule(.bool(false), version: 3, key: key)),
        ToldRule(seen: try c.rule(.bool(true), version: 4, key: key)), ToldRule(),
        ToldRule(closed: PolicyClosed(kind: .folder, key: "fld_1")),
      ]
    }
    let expected: [PolicyVerdict.Verdict] = [
      .current, .current, .old, .current, .refused, .current,
    ]
    let writes = c.host.storage.writes.withLock { $0 }
    #expect(try c.rules.told(all(c), now: c.now) == expected)
    #expect(c.host.storage.writes.withLock { $0 } == writes + 1)
    for (one, verdict) in zip(try all(alone), expected) where verdict != .refused {
      if let rule = one.seen { #expect(try alone.seen(rule) == verdict) }
      if let what = one.closed {
        #expect(try alone.rules.closed(what, now: alone.now) == verdict)
      }
    }
    #expect(c.rules.known.rules.map(\.revision) == alone.rules.known.rules.map(\.revision))
    #expect(c.rules.known.closed == alone.rules.known.closed)
  }

  @Test func whatNeedsNoSignatureIsBounded() throws {
    let c = try PolicyCase()
    try c.host.state.change { state in
      for n in 0..<PolicyRules.mostClosed {
        state.closedOnes = state.closedOnes ?? [:]
        state.closedOnes?["folder \(n)"] = .init(at: 1)
        state.policyRules?["thing_setting \(n)"] = .init(
          epoch: 7, revision: 0, digest: "", removed: false, closed: .rule)
      }
    }
    #expect(try closed(c, .folder, "more") == .refused)
    #expect(try closed(c, .thingSetting, "more") == .refused)
    #expect(try closed(c, .thingSetting, "1") == .current)
  }

  /// A hand in the database and one signature would leave no version for those that come.
  @Test func aVersionThatLeapsIsRefused() throws {
    let c = try PolicyCase()
    #expect(try c.seen(c.rule(.string("block"), version: 5)) == .current)
    for version in [(1 << 53) - 2, 1 << 40, 6 + PolicyRules.versionLeap] {
      #expect(try c.seen(c.rule(.string("allow"), version: version)) == .refused, "\(version)")
    }
    #expect(try c.seen(c.rule(.string("allow"), version: 5 + PolicyRules.versionLeap)) == .current)
  }

  @Test func aLimitOfALaterTimeIsRefused() throws {
    let c = try PolicyCase()
    let year = c.now.millis + 365 * day
    #expect(try c.seen(c.limit(50, at: year)) == .refused)
    #expect(try c.seen(c.limit(50, at: c.now.millis + PolicyRules.limitAhead + 1)) == .refused)
    #expect(try c.seen(c.limit(50, at: c.now.millis + PolicyRules.limitAhead)) == .current)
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
