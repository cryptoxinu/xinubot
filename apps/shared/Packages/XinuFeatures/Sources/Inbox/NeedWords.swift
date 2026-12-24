import Look
import XinuCards
import XinuProtocol

/// A thing that waits for the owner, as one question and one line.
enum NeedWords {
  static func question(_ card: CardRecord) -> String {
    switch card.body {
    case .approval:
      guard let model = try? ApprovalModule.model(card), case .success(let approval) = model.check
      else { return "Something asks for you" }
      return ActionWords.title(approval.content) + "?"
    case .question(let question): return first(question.prompt) ?? "A question for you"
    case .draft(let draft): return "A draft to \(recipient(draft) ?? "look at")"
    case .challenge(let challenge): return "A check on \(challenge.site)"
    case .signIn(let account): return "Sign in to \(account.accountId)?"
    case .grantRenewal(let renewal):
      return renewal.grants.count == 1
        ? "Renew a permission?" : "Renew \(renewal.grants.count) permissions?"
    default: return Words.kind(card.kind)
    }
  }

  static func line(_ card: CardRecord) -> String? {
    switch card.body {
    case .approval:
      guard let model = try? ApprovalModule.model(card), case .success(let approval) = model.check
      else { return nil }
      return ActionWords.brief(approval.content.target)
    case .draft(let draft): return first(draft.text)
    case .challenge(let challenge): return challenge.reason
    case .signIn: return "Its bot cannot go on without it"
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
