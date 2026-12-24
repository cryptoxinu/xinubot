import Look
import XinuCards
import XinuProtocol
import XinuVerify

/// A thing that waits for the owner, as one question and one line.
enum NeedWords {
  /// The question alone in a line, so with the site in it.
  static func whole(_ card: CardRecord) -> String {
    guard case .approval = card.body, let content = approval(card)?.content,
      let site = ActionWords.place(content.target)?.words
    else { return question(card) }
    return switch (content.tool, content.operation) {
    case ("sign_in", _): "Sign in to \(site)?"
    case ("browser", "act"): "Act on \(site)?"
    default: question(card)
    }
  }

  private static func approval(_ card: CardRecord) -> VerifiedApproval? {
    guard let model = try? ApprovalModule.model(card) else { return nil }
    return try? model.check.get()
  }

  static func question(_ card: CardRecord) -> String {
    switch card.body {
    case .approval:
      return approval(card).map { ActionWords.question($0.content) } ?? "Something asks for you"
    case .question(let question): return first(question.prompt) ?? "A question for you"
    case .draft(let draft): return "A draft to \(recipient(draft) ?? "look at")"
    case .challenge(let challenge): return "A check on \(challenge.site)"
    case .signIn(let account): return "Sign in to \(account.accountId)?"
    case .grantRenewal(let renewal):
      return renewal.grants.count == 1
        ? "Renew a permission?" : "Renew \(renewal.grants.count) permissions?"
    case .notice(let notice): return notice.text
    case .proposal(let proposal): return proposal.oneLine ?? "Is this change right?"
    case .digest(let digest):
      return digest.items.first(where: \.asksOwner)?.title ?? Words.kind(card.kind)
    default: return Words.kind(card.kind)
    }
  }

  static func line(_ card: CardRecord) -> String? {
    switch card.body {
    case .approval:
      return approval(card).map(\.content.target).flatMap {
        ActionWords.place($0)?.words ?? ActionWords.brief($0)
      }
    case .draft(let draft): return first(draft.text)
    case .challenge(let challenge): return challenge.reason
    case .signIn: return "Its bot cannot go on without it"
    case .proposal(let proposal): return proposal.contradicts.map { "Now believed: \($0)" }
    case .digest(let digest): return digest.items.first(where: \.asksOwner)?.summary
    default: return nil
    }
  }

  static func recipient(_ draft: DraftCard) -> String? {
    draft.recipients.first.map { $0.name ?? $0.handle }
  }

  private static func first(_ markdown: String) -> String? {
    Markdown.blocks(markdown).lazy.compactMap(BotRow.plain).first { !$0.isEmpty }
  }
}
