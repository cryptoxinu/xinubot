import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuVerify

@testable import XinuSecurity

private let start = Date(millis: 1_800_000_000_000)

/// Several posts of one draft: one yes to exactly these, each once and in this order (L44, rule 4).
@Suite struct VerifySeries {
  private let target = SendTarget.x(XTarget(account: "acc_1", attachments: []))
  private let texts = ["One", "Two", "Three"]
  private var whole: String { texts.joined(separator: "\n\n---\n\n") }

  private func part(_ at: Int, _ text: String, after: String?) throws -> PreparedPart {
    var fields: JSONObject = [
      "channel": .string("x"), "account": .string("acc_1"), "attachments": .array([]),
    ]
    if let after { fields["follows"] = .string(after) }
    let content = ActionContent(
      tool: "draft_message", operation: "send", bot: "sage", space: "personal", machine: "host",
      binding: 1, target: fields, payloadSha256: sha256Hex(text))
    return PreparedPart(
      actionId: "act_\(at)", content: content, text: text, digest: try actionDigest(content))
  }

  private func answer(
    earlier: [EarlierCopy] = [], change: (inout [PreparedPart]) throws -> Void = { _ in }
  ) throws -> PrepareAnswer {
    var parts: [PreparedPart] = []
    for (at, text) in texts.enumerated() {
      parts.append(try part(at, text, after: parts.last?.actionId))
    }
    let first = parts[0]
    try change(&parts)
    return PrepareAnswer(
      actionId: first.actionId, content: first.content, text: first.text, digest: first.digest,
      expiresAt: start.millis + 60_000, epoch: 4, policyVersion: 1, floor: true,
      rules: .array([]), choices: [.once, .deny], covers: [], earlier: earlier, flags: [],
      series: PreparedSeries(seriesId: "ser_1", members: parts))
  }

  /// The same digest again, so that only what is asked about here can refuse it.
  private func edit(_ part: inout PreparedPart, _ change: (inout ActionContent) -> Void) throws {
    change(&part.content)
    part.digest = try actionDigest(part.content)
  }

  @Test func showsAllThatIsSigned() throws {
    let (approval, differences) = try verify(prepared: answer(), text: whole, target: target)
    #expect(differences.isEmpty && approval.payloadText == whole)
    #expect(approval.series?.parts.map(\.text) == texts)
    #expect(approval.series?.parts.map(\.member.actionId) == ["act_0", "act_1", "act_2"])
    #expect(approval.choices == [.once, .deny])
  }

  @Test func refusesAnyOtherSeriesThanTheOneThatIsShown() throws {
    let changes: [(String, (inout [PreparedPart]) throws -> Void)] = [
      ("moved", { $0.swapAt(1, 2) }),
      ("taken out", { $0.removeLast() }),
      ("added", { $0.append(try part(3, "Four", after: "act_2")) }),
      ("twice", { $0[2] = $0[1] }),
      ("other words", { $0[1] = try part(1, "Zwei", after: "act_0") }),
      ("words that are not the ones signed", { $0[1].text = "Zwei" }),
      ("another digest", { $0[1].digest = $0[0].digest }),
      ("another account", { try edit(&$0[1]) { $0.target["account"] = .string("acc_2") } }),
      ("after another one", { try edit(&$0[2]) { $0.target["follows"] = .string("act_0") } }),
      ("after none", { try edit(&$0[1]) { $0.target["follows"] = nil } }),
      ("a picture", { try edit(&$0[1]) { $0.target["attachments"] = .array([.string("a")]) } }),
      ("one more field", { try edit(&$0[1]) { $0.target["edits"] = .string("12") } }),
      ("another tool", { try edit(&$0[1]) { $0.tool = "mail" } }),
    ]
    for (name, change) in changes {
      #expect(throws: VerifyError.self, "\(name)") {
        try verify(prepared: answer(change: change), text: whole, target: target)
      }
    }
    // The owner saw one text, and it would go as three.
    #expect(throws: VerifyError.seriesMismatch) {
      try verify(prepared: answer(), text: "One", target: target)
    }
  }

  @Test func aSeriesIsNeverAllowedForMoreThanOnce() throws {
    var prepared = try answer()
    prepared.choices = [.once, .task, .always, .deny]
    #expect(throws: VerifyError.seriesMismatch) {
      try verify(prepared: prepared, text: whole, target: target)
    }
  }

  /// The cases of `partsIn` in the daemon. Both have to cut a text at the same places.
  @Test func cutsATextAsTheMacDoes() {
    let cases: [(String, [String])] = [
      ("a\n---\nb", ["a", "b"]), ("a\r\n-----  \r\nb", ["a", "b"]), ("a\n---", ["a"]),
      ("a\n--\nb", ["a\n--\nb"]), ("a --- b", ["a --- b"]), ("---\na", ["---\na"]),
      ("a\n --- \n\nb\n\t---\nc", ["a", "b", "c"]), ("a\n---\n---\nb", ["a", "---\nb"]),
      ("a\u{2028}---\u{2028}b", ["a\u{2028}---\u{2028}b"]), ("a\n---x\nb", ["a\n---x\nb"]),
      ("a\r\nb\n---\nc", ["a\r\nb", "c"]),
    ]
    for (text, parts) in cases {
      #expect(partsOfSeries(text).map { Array($0.utf8) } == parts.map { Array($0.utf8) }, "\(text)")
    }
  }

  @Test func oneSignatureNamesEveryPostInItsOrder() async throws {
    let vault = SoftwareVault()
    let keys = KeyRef(for: "one")
    _ = vault.makeDeviceKey(keys)
    let gate = ApprovalGate(
      signer: try vault.makeApprovalKey(keys), deviceId: "dev_1", epoch: 4, now: { start })
    let copy = EarlierCopy(id: "act_9", state: "confirmed", at: 1)
    let approval = try verify(prepared: answer(earlier: [copy]), text: whole, target: target)
      .approval
    let signed = try await gate.decide(
      approval, .once, covering: [], despite: true, reason: "Post")
    #expect(vault.state.withLock { $0.prompts } == ["Post"])
    let key = try #require(try vault.signers(keys).approval).publicKey
    #expect(verifySignature(signed.authority.body, signed.authority.signature, key))
    #expect(signed.authority.kind == .approval && signed.grant == nil && signed.selection == nil)
    guard
      case .series(let body) = try parseSignedBody(
        signed.authority.body, expected: [.approvalSeries])
    else {
      Issue.record("no series was signed")
      return
    }
    #expect(body.seriesId == "ser_1" && body.members == approval.series?.parts.map(\.member))
    #expect(body.despite == ["act_9"] && body.epoch == 4 && body.deviceId == "dev_1")
    await #expect(throws: GateError.notOffered) {
      try await gate.decide(approval, .always, covering: [], despite: false, reason: "")
    }
  }
}
