import Foundation
import XinuCards
import XinuProtocol

/// A text that the owner sends by hand (L23, rule 18; L35, rule 45): opened in the Messages of this device, or its words
/// copied for an app that nothing can be opened in. Only the Mac knows which of the two it is, for the texts of all
/// services look the same here.
enum DraftByHand: CardPart {
  static let id = "drafts.by_hand"
  static let kind = CardKind.draft

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .draft(let draft) = card.body, AfterSend(draft, status) == nil,
      [.open, .prepared].contains(status.draft ?? draft.state),
      !draft.text.isEmpty || draft.actOnX != nil
    else { return [] }
    // With "Send" beside it, this is the other way. Without it, it is the only one.
    let style: ActionStyle = cannotSend(draft) ? .main : .plain
    switch draft.byHand {
    case .messages:
      let title: LocalizedStringResource =
        status.fillsInMessages ? "Open in Messages" : "Copy and open Messages"
      return [
        CardAction(
          id: "handoff", title: title, style: style, effect: .openInMessages(rev: draft.rev),
          confirm: Addressed(draft.target).attachments.isEmpty
            ? nil : "The files of this draft do not go along. Open the text without them?")
      ]
    case .x:
      // Not before the owner has looked, and not what X's page cannot hold.
      guard draft.x?.mustLook != true else { return [] }
      let check: LocalizedStringResource? = draft.xDestinationToReview.map { id in
        "The post could not be checked. Reply to https://x.com/i/status/\(id)?"
      }
      return [
        CardAction(
          id: "handoff", title: "Open in X", style: style, effect: .openOnX(rev: draft.rev),
          confirm: check)
      ]
    case .copy: return [copy(draft, style)]
    case nil, .unknown: return cannotSend(draft) ? [copy(draft, style)] : []
    }
  }

  /// No try can change it, unlike a Mac that is locked.
  private static func cannotSend(_ draft: DraftCard) -> Bool {
    switch draft.canSend {
    case .unsupported, .copyOnly, .replyWindow, .outOfScope, .noRight, .switchedOff, .tooLarge:
      true
    case nil, .ok, .hostLocked, .permissionMissing, .unknown: false
    }
  }

  private static func copy(_ draft: DraftCard, _ style: ActionStyle) -> CardAction {
    CardAction(
      id: "copy_text", title: "Copy text", style: style, effect: .copy(words(draft)),
      confirm: Addressed(draft.target).attachments.isEmpty
        ? nil : "The files of this draft do not go along. Copy the text without them?")
  }

  /// With the signature that would go below them.
  static func words(_ draft: DraftCard) -> String {
    guard draft.withSignature, let block = DraftSend.signature(draft.lint)
    else { return draft.text }
    return "\(draft.text)\n\n\(block)"
  }
}
