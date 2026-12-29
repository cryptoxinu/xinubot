import Foundation
import XinuProtocol
import XinuSigning

public enum VerifyError: Error, Equatable {
  case notAnApproval
  case wrongCreator
  /// `digestInput` is not the canonical text of an `ActionContent`.
  case unreadableContent
  /// The payload is too large for the card. Fetch the blob of that name and verify again.
  case payloadNeeded(Sha256)
  case payloadMismatch
  case targetMismatch
  case digestMismatch
  case grantMismatch
  case notASheet
  /// A sheet that does not hold the terms that it shows.
  case sheetMismatch
  /// The sends of a series are not the ones that the draft shows, in its order.
  case seriesMismatch
}

/// An action whose content was hashed on this device. The signing sheet draws from this and from nothing else.
/// `verify` and `verify(prepared:)` are the only ways to make one.
public struct VerifiedApproval: Sendable, Equatable {
  public let actionId: ActionId
  public let digest: Sha256
  public let content: ActionContent
  public let payload: Data
  public let choices: [ApprovalDecision]
  /// The task that asks. "For this task" is offered only when it is known, for the grant names it.
  public let runId: RunId?
  private let grant: GrantBody?
  /// The sheet that "from now on" signs too (L42c, rule 23): that of the work that asks, else the everyday one of the
  /// bot. On a full one that decision is not offered.
  public let selection: VerifiedOffer?
  public let covers: [GrantSwitch]
  public let policyVersion: Int
  public let epoch: Int
  public let expiresAt: Date
  public let floor: Bool
  public let rule: String
  public let taintSource: String?
  public let disclosure: String?
  public let earlier: [EarlierCopy]
  public let draftFlags: [DraftFlag]
  public let draftNotes: [DraftNote]
  /// What code states of the place that it goes to. Each stands among the `warnings` as well, in words.
  public let draftFacts: [DraftFact]
  public let warnings: [String]
  public let mayHaveGone: String?
  /// Of a draft that goes out as several sends. `payload` is then all of its text.
  public let series: VerifiedSeries?
  /// The item of the vault that this act uses. What is said here of the act is a part of what is signed. The rest, such as
  /// the title, is compared with the seal of the item before anybody signs.
  public let vault: VaultUseShown?

  fileprivate init(
    actionId: ActionId, digest: Sha256, content: ActionContent, payload: Data,
    choices: [ApprovalDecision], runId: RunId?, grant: GrantBody?, selection: VerifiedOffer?,
    covers: [GrantSwitch], policyVersion: Int,
    epoch: Int, expiresAt: Millis, floor: Bool, rule: String, taintSource: String?,
    disclosure: String?, earlier: [EarlierCopy], prepared: PrepareAnswer? = nil,
    series: VerifiedSeries? = nil, vault: VaultUseShown? = nil, usesVault: Bool = false
  ) {
    self.actionId = actionId
    self.digest = digest
    self.content = content
    self.payload = payload
    self.choices = choices.filter {
      switch $0 {
      // One use, for which Xinu Host has made a key. Without that no yes could open anything.
      case .once where usesVault: vault?.offer != nil
      case .task where usesVault, .always where usesVault: false
      case .task: series == nil && !floor && grant != nil && runId != nil
      case .always: series == nil && !floor && selection != nil
      default: true
      }
    }
    self.runId = runId
    self.grant = floor ? nil : grant
    self.selection = floor ? nil : selection
    self.covers = covers
    self.policyVersion = policyVersion
    self.epoch = epoch
    self.expiresAt = Date(millis: expiresAt)
    self.floor = floor
    self.rule = rule
    self.taintSource = taintSource
    self.disclosure = disclosure
    self.earlier = earlier
    draftFlags = prepared?.flags ?? []
    draftNotes = prepared?.notes ?? []
    draftFacts = prepared?.facts ?? []
    warnings = prepared?.warnings ?? []
    mayHaveGone = prepared?.mayHaveGone
    self.series = series
    self.vault = vault
  }

  /// The permission that a decision signs too, in the form in which it is shown and signed. Nil when it makes none.
  /// "For this task" narrows the one of the card to the task (rule 15), and "from now on" is a term of the sheet.
  public func grant(
    for decision: ApprovalDecision, covering: Set<GrantSwitch> = []
  ) -> GrantBody? {
    guard choices.contains(decision) else { return nil }
    if decision == .always { return term?.grant(covering: covering) }
    guard decision == .task, var grant else { return nil }
    grant.scope = .task
    grant.runId = runId
    grant.coversTainted = covering.contains(.tainted)
    grant.coversDisclosure = covering.contains(.disclosure)
    return grant
  }

  /// What the owner may turn on with a decision.
  public func switches(for decision: ApprovalDecision) -> [GrantSwitch] {
    switch decision {
    case .task: covers
    case .always: term?.switches ?? []
    default: []
    }
  }

  /// The term that answers this same question the next time.
  public var term: MandateTerm? { selection.flatMap { answering(content, in: $0) } }

  /// Nil when the payload is no text, so it cannot be shown in full.
  public var payloadText: String? { String(data: payload, encoding: .utf8) }
}

/// Hashes payload and content again and compares both. Throws on any difference.
public func verify(_ card: CardRecord, payload fetched: Data? = nil) throws -> VerifiedApproval {
  guard case .approval(let body) = card.body else { throw VerifyError.notAnApproval }
  guard card.createdBy == .engine else { throw VerifyError.wrongCreator }
  guard
    let content = try? parseCanonical(body.digestInput, as: ActionContent.self, whole: true)
  else { throw VerifyError.unreadableContent }
  let payload = try checkedPayload(body.payload, fetched, content.payloadSha256)
  guard content.target == body.target, content.machine == body.machine,
    body.account == nil || content.target["account"] == body.account.map(JSONValue.string)
  else { throw VerifyError.targetMismatch }
  let use = vaultUse(content.target)
  guard body.vault == nil || use != nil && body.vault?.isOf(use) == true else {
    throw VerifyError.targetMismatch
  }
  try check(body.grant, against: content, epoch: body.epoch)
  let selection = try body.selection.map { try verify($0) }
  if let selection {
    let sheet = selection.sheet
    guard sheet.bot == content.bot, sheet.space == content.space,
      sheet.epoch == body.epoch,
      !body.choices.contains(.always) || answering(content, in: selection) != nil
    else { throw VerifyError.sheetMismatch }
  }
  return VerifiedApproval(
    actionId: body.actionId, digest: sha256Hex(body.digestInput), content: content,
    payload: payload, choices: body.choices, runId: card.runId, grant: body.grant,
    selection: selection,
    covers: body.covers,
    policyVersion: body.policyVersion, epoch: body.epoch, expiresAt: body.expiresAt,
    floor: body.floor, rule: body.rule, taintSource: body.taintSource,
    disclosure: body.disclosure, earlier: body.earlier, vault: body.vault, usesVault: use != nil)
}

/// Nil when the act uses nothing of the vault.
public func vaultUse(_ target: JSONObject) -> VaultUseTarget? {
  guard target["item"] != nil, target["version"] != nil, target["place"] != nil,
    let bytes = try? JSONEncoder().encode(target)
  else { return nil }
  return try? JSONDecoder().decode(VaultUseTarget.self, from: bytes)
}

extension VaultUseShown {
  fileprivate func isOf(_ use: VaultUseTarget?) -> Bool {
    item == use?.item && version == use?.version && fields == use?.fields && place == use?.place
  }
}

private func checkedPayload(
  _ inline: String, _ fetched: Data?, _ expected: Sha256
) throws -> Data {
  let bytes = fetched ?? Data(inline.utf8)
  if sha256Hex(bytes) == expected { return bytes }
  // The card then holds the name of the blob instead of the text.
  if fetched == nil, inline == expected { throw VerifyError.payloadNeeded(expected) }
  throw VerifyError.payloadMismatch
}

private func answering(_ content: ActionContent, in sheet: VerifiedOffer) -> MandateTerm? {
  sheet.fresh.first {
    ($0.grant.isFor(content) || $0.grant.tells(content)) && $0.grant.binding == content.binding
  }
}

extension GrantBody {
  /// This very tool, as it is now where a server has it.
  fileprivate func isFor(_ content: ActionContent) -> Bool {
    tool == content.tool && operation == content.operation
      && (toolDigest == nil || content.target["toolDigest"] == toolDigest.map(JSONValue.string))
  }

  /// Of a tool that only reads at a server the question is what that server may be told. The permission is about the
  /// server then, for all its tools that only read, and allows nothing that they do.
  fileprivate func tells(_ content: ActionContent) -> Bool {
    operation == "disclose" && toolDigest == nil && content.tool.hasPrefix("mcp:")
      && content.tool.hasPrefix(tool + ":")
      && tool.split(separator: ":", omittingEmptySubsequences: false).count == 2
  }
}

/// A grant may never reach further than the action that is shown with it.
private func check(_ grant: GrantBody?, against content: ActionContent, epoch: Int) throws {
  guard let grant else { return }
  guard grant.isFor(content) || grant.tells(content), grant.bot == content.bot,
    grant.space == content.space, grant.binding == content.binding, grant.epoch == epoch,
    grant.scope == .standing, grant.runId == nil, !grant.coversTainted, !grant.coversDisclosure
  else { throw VerifyError.grantMismatch }
}

/// What the daemon froze differently from what the editor held.
public enum DraftDifference: Sendable, Equatable, Hashable {
  /// `account` is also the address that a mail goes from.
  case account, recipients, copies, subject, attachments, conversation
  case other(String)
}

/// Checks the answer of `/drafts/{id}/prepare`. The text must be byte for byte the owner's; a difference in the target
/// is returned, and the sheet shows it.
public func verify(
  prepared answer: PrepareAnswer, text: String, signature: String? = nil, target: SendTarget,
  rule: String = ""
) throws -> (approval: VerifiedApproval, differences: [DraftDifference]) {
  guard try actionDigest(answer.content) == answer.digest else { throw VerifyError.digestMismatch }
  guard answer.content.tool == "draft_message", answer.content.operation == "send" else {
    throw VerifyError.notAnApproval
  }
  let whole = signature.map { "\(text)\n\n\($0)" } ?? text
  let bytes = Data(whole.utf8)
  let series = try answer.series.map {
    try verify($0, of: answer, text: text, signature: signature)
  }
  if series == nil {
    guard bytes.elementsEqual(answer.text.utf8), sha256Hex(bytes) == answer.content.payloadSha256
    else { throw VerifyError.payloadMismatch }
  }
  try check(answer.grant, against: answer.content, epoch: answer.epoch)
  let held = try object(target)
  let approval = VerifiedApproval(
    actionId: answer.actionId, digest: answer.digest, content: answer.content,
    // The answer names no task, so nothing is offered for one.
    payload: bytes, choices: answer.choices, runId: nil, grant: answer.grant,
    selection: nil,
    covers: answer.covers,
    policyVersion: answer.policyVersion, epoch: answer.epoch, expiresAt: answer.expiresAt,
    floor: answer.floor, rule: rule, taintSource: nil, disclosure: nil, earlier: answer.earlier,
    prepared: answer, series: series)
  return (approval, differences(held, answer.content.target))
}

private func object(_ value: some Encodable) throws -> JSONObject {
  try JSONDecoder().decode(JSONObject.self, from: JSONEncoder().encode(value))
}

private func differences(_ held: JSONObject, _ frozen: JSONObject) -> [DraftDifference] {
  let changed = Set(held.keys).union(frozen.keys).filter { held[$0] != frozen[$0] }
  var seen: Set<DraftDifference> = []
  return changed.sorted().compactMap { key in
    let difference: DraftDifference =
      switch key {
      case "account", "from": .account
      case "to", "participants": .recipients
      case "cc", "bcc": .copies
      case "subject": .subject
      case "attachments": .attachments
      case "conversation", "chat", "threadTs", "replyTo", "audienceDigest", "membersDigest":
        .conversation
      default: .other(key)
      }
    return seen.insert(difference).inserted ? difference : nil
  }
}

extension Date {
  public init(millis: Millis) { self.init(timeIntervalSince1970: Double(millis) / 1000) }
  public var millis: Millis { Millis((timeIntervalSince1970 * 1000).rounded(.down)) }
}
