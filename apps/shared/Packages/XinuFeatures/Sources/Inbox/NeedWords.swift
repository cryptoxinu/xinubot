import Foundation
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
    case ("buy", "checkout"): "\(ActionWords.title(content)) at \(site)?"
    default: question(card)
    }
  }

  /// The words name where an act goes or which site asks. That is never cut: by it the owner decides whom to trust.
  static func namesPlace(_ card: CardRecord) -> Bool {
    [CardKind.approval, .challenge, .errand, .call].map(\.rawValue).contains(card.kind)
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
    case .secretForm(let form):
      if let company = form.once { return "Sign in at \(company)?" }
      return "Fill in: \(VaultWords.kind(form.itemKind).lowercased())?"
    case .signIn(let ask):
      // The address says whose page it is. A name that somebody gave it could say anything.
      return SiteAsk(card.id, ask).map { "Sign in to \($0.name)?" } ?? "Sign in again?"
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
    case .errand(let errand): return ErrandWords.question(errand)
    case .call(let call): return CallWords.question(call)
    case .modelPicker(let picker): return picker.title
    case .house(let house): return house.line
    case .screenHelp(let help): return first(help.question) ?? "Your bot needs your hand"
    case .redactReview: return "Are these all the places to black out?"
    case .fileHandoff(let handoff): return handoff.wanted
    case .find(let find): return find.title
    case .file(let file): return file.name
    case .files(let files): return FilesModule.title(files)
    case .notice(let notice): return notice.text
    case .proposal(let proposal): return proposal.oneLine ?? "Is this change right?"
    case .digest(let digest):
      return digest.items.first(where: \.asks)?.title ?? Words.kind(card.kind)
    default: return Words.kind(card.kind)
    }
  }

  static func line(_ card: CardRecord) -> String? {
    switch card.body {
    case .approval:
      return approval(card).flatMap { ActionWords.about($0.content, payload: $0.payloadText) }
    case .draft(let draft):
      return [subject(draft), first(draft.text, isLetter: true)].compactMap(\.self)
        .joined(separator: ": ")
    case .challenge(let challenge): return challenge.reason
    case .secretForm(let form): return first(form.why)
    case .mandate:
      let all = sheets(card)
      return all.first.map {
        $0.sheet.purpose + (all.count == 1 ? "" : ", and \(all.count - 1) more")
      }
    case .reminder(let reminder): return ReminderModule.line(reminder, now: .now)
    case .find(let find): return find.why
    case .errand(let errand): return "\(errand.purpose) (\(ErrandWords.site(errand.site)))"
    case .call(let call): return "\(CallWords.line(call)): \(call.asks)"
    case .files(let files): return files.request
    case .redactReview(let review): return RedactReviewModule.line(review)
    case .fileHandoff(let handoff): return handoff.name
    case .signIn(let account) where account.of == .site: return SiteWords.card(account.reason)
    case .signIn(let account):
      return account.name.map { ConnectionWords.card(account, $0) }
        ?? SignInModule.words(account.reason)
    case .grantRenewal(let renewal):
      return renewal.grants.map {
        "\(GrantWords.what($0.body)) \(GrantWords.subject($0.body.subject))"
      }
      .joined(separator: "\n")
    case .proposal(let proposal): return proposal.known.map { "Now believed: \($0)" }
    case .digest(let digest): return digest.items.first(where: \.asks)?.summary
    default: return nil
    }
  }

  /// What the owner can send for something that ran out. It never repeats what the card says: these would be the owner's
  /// own words, and a website or a mail may have written that.
  static func askAgain(_ card: CardRecord, now: Date) -> String {
    let what =
      switch card.body {
      case .approval: "what you wanted to do"
      case .question: "your question"
      case .challenge: "the check on a website"
      case .signIn: "the sign-in"
      case .proposal: "the change that you suggested"
      case .grantRenewal: "the permissions that were to be renewed"
      case .draft: "your draft"
      default: "what you asked"
      }
    let end = card.endsAt.map { " " + Words.at(Date(millis: $0), now: now) } ?? ""
    return "The time for \(what) ran out\(end). If it still matters, please ask me again."
  }

  static func recipient(_ draft: DraftCard) -> String? {
    draft.recipients.first.map { $0.name ?? $0.handle }
  }

  private static func subject(_ draft: DraftCard) -> String? {
    guard case .mail(let mail) = draft.target, !mail.subject.isEmpty else { return nil }
    return mail.subject
  }

  /// `isLetter`: it begins with "Hi Mara," which says nothing here, as her name stands above it.
  private static func first(_ markdown: String, isLetter: Bool = false) -> String? {
    Markdown.blocks(markdown).lazy.compactMap(BotRow.plain)
      .first { !$0.isEmpty && !(isLetter && ActionWords.isGreeting($0)) }
  }
}
