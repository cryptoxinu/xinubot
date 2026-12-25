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

  private static func sheets(_ card: CardRecord) -> [VerifiedOffer] {
    (try? verify(mandates: card)) ?? []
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
    case .mandate:
      // The name of the bot stands above it.
      return sheets(card).first.map {
        let words = MandateWords.title($0.offer, bot: "it", now: .now)
        return words.prefix(1).uppercased() + words.dropFirst()
      } ?? "A sheet that cannot be signed"
    case .reminder(let reminder): return reminder.text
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
    case .mandate:
      let all = sheets(card)
      let ends = all.contains { MandateWords.rests($0.offer, now: .now) != nil }
      return all.first.map {
        (ends ? MandateWords.endsForGood + " " : "") + $0.sheet.purpose
          + (all.count == 1 ? "" : ", and \(all.count - 1) more")
      }
    case .reminder(let reminder): return ReminderModule.line(reminder, now: .now)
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
