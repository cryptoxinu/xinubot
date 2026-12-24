import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSigning
import XinuSync
import XinuVerify

/// What the signing sheet shows and what a tap on it does. Everything it shows comes from a body whose hash was
/// checked on this device.
@MainActor @Observable
final class SigningModel {
  enum Content {
    case loading
    case decision(VerifiedApproval, differences: [DraftDifference])
    case renewal([GrantRenewal])
    case owner(OwnerBody, change: String?)
    /// Nothing can be signed. The sheet says why.
    case refused(String)
  }

  let item: SigningItem
  private(set) var content: Content = .loading
  private(set) var isSigning = false
  private(set) var isDone = false
  /// Why the last try did not go through.
  private(set) var problem: String?
  /// The end of the content was on screen.
  private(set) var wasReadToTheEnd = false
  var choice: ApprovalDecision = .once {
    didSet { if choice != oldValue { startReadingAgain() } }
  }
  private(set) var covering: Set<GrantSwitch> = []

  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let close: () -> Void
  @ObservationIgnored private var isEndVisible = false

  init(_ item: SigningItem, workspace: Workspace, close: @escaping () -> Void) {
    self.item = item
    self.workspace = workspace
    self.close = close
  }

  func load() async {
    guard case .loading = content else { return }
    switch item.request {
    case .decision(let approval, let decision):
      content = .decision(approval, differences: [])
      choice = approval.choices.contains(decision) ? decision : .once
    case .renewal(let card):
      guard case .grantRenewal(let body) = card.body, card.createdBy == .engine else {
        content = .refused("This card did not come from Xinu Bot itself.")
        return
      }
      content = .renewal(body.grants)
    case .owner(let body): content = .owner(body, change: change(of: body))
    case .draft(let draft, let rev, let target, let text):
      do {
        let (approval, differences) = try await workspace.prepare(
          draft: draft, rev: rev, text: text, target: target)
        content = .decision(approval, differences: differences)
      } catch { content = .refused(Words.problem(error)) }
    }
  }

  /// The change that a suggestion makes, only when it is the one whose digest gets signed.
  private func change(of body: OwnerBody) -> String? {
    guard case .proposal(let proposal) = body, case .proposal(let card)? = item.card?.body,
      sha256Hex(card.diff) == proposal.diffDigest
    else { return nil }
    return card.diff
  }

  // MARK: Reading

  func end(isVisible: Bool) {
    isEndVisible = isVisible
    if isVisible { wasReadToTheEnd = true }
  }

  /// Another choice shows more to read, such as the whole permission.
  private func startReadingAgain() {
    if choice != .task, choice != .always { covering = [] }
    if !isEndVisible { wasReadToTheEnd = false }
  }

  // MARK: Choices

  var approval: VerifiedApproval? {
    if case .decision(let approval, _) = content { approval } else { nil }
  }

  /// How long the answer counts. A floor card offers one only.
  var standingChoices: [ApprovalDecision] {
    [.once, .task, .always].filter { approval?.choices.contains($0) == true }
  }

  var grant: GrantBody? { choice == .task || choice == .always ? approval?.grant : nil }

  func isOffered(_ kind: GrantSwitch) -> Bool { approval?.covers.contains(kind) == true }

  func set(_ kind: GrantSwitch, _ on: Bool) {
    guard isOffered(kind) else { return }
    if on { covering.insert(kind) } else { covering.remove(kind) }
  }

  var canSign: Bool {
    guard wasReadToTheEnd, !isSigning, !isDone, workspace.link.isLive, workspace.canApprove
    else { return false }
    switch content {
    case .decision(let approval, _):
      return approval.payloadText != nil && approval.choices.contains(choice)
        && approval.expiresAt > workspace.now()
    case .renewal(let grants): return !grants.isEmpty
    case .owner(let body, let change):
      // A suggestion whose text is not the one that gets signed cannot be shown, so it cannot be signed.
      if case .proposal = body { return change != nil }
      return true
    case .loading, .refused: return false
    }
  }

  /// Why the button is grey, in the order in which the owner can do something about it.
  var hint: LocalizedStringResource? {
    if case .refused = content { return nil }
    if !workspace.canApprove { return "This device cannot approve. Pair it again to change that." }
    if !workspace.link.isLive { return "This needs a connection to your Mac." }
    if let approval, approval.expiresAt <= workspace.now() { return "This request expired." }
    if approval != nil, approval?.payloadText == nil {
      return "This cannot be shown in full, so it can only be denied."
    }
    if !wasReadToTheEnd { return "Read to the end to go on." }
    return nil
  }

  // MARK: Signing

  func sign() async {
    guard canSign else { return }
    await signing { [workspace, item, covering, choice] in
      switch self.content {
      case .decision(let approval, _):
        try await workspace.decide(
          approval, choice, covering: covering, despite: !approval.earlier.isEmpty,
          reason: ActionWords.title(approval.content), thread: item.card?.threadId,
          card: item.card?.id)
      case .renewal:
        guard let card = item.card ?? self.renewalCard else { return }
        try await workspace.renew(card, reason: "Renew these permissions")
      case .owner(let body, _):
        try await workspace.submit(body, reason: OwnerWords.title(body))
      case .loading, .refused: return
      }
    }
  }

  private var renewalCard: CardRecord? {
    if case .renewal(let card) = item.request { card } else { nil }
  }

  /// "Never" is a rule for the time to come, so it is signed. A plain "Deny" is not.
  func never() async {
    guard let approval, approval.choices.contains(.never), workspace.link.isLive else { return }
    await signing { [workspace, item] in
      try await workspace.decide(
        approval, .never, reason: "Never allow this", thread: item.card?.threadId,
        card: item.card?.id)
    }
  }

  func deny() async {
    guard let approval else { return close() }
    do {
      try await workspace.deny(
        approval.actionId, expiresAt: approval.expiresAt.millis, thread: item.card?.threadId,
        card: item.card?.id)
      close()
    } catch { problem = Words.problem(error) }
  }

  /// The change of the rules that this sheet can put away.
  var change: ProposalId? {
    if case .owner(.policy(let policy), _) = content { policy.pendingId } else { nil }
  }

  func decline() async {
    guard let change, !isSigning, !isDone else { return }
    do {
      try await workspace.decline(change: change)
      isDone = true
      close()
    } catch { problem = Words.problem(error) }
  }

  func dismiss() { if !isSigning { close() } }

  private func signing(_ work: () async throws -> Void) async {
    guard !isSigning else { return }
    isSigning = true
    problem = nil
    defer { isSigning = false }
    do {
      try await work()
      isDone = true
      close()
    } catch WorkspaceError.notSigned {
      // A closed Face ID changes nothing.
    } catch { problem = Words.problem(error) }
  }
}
