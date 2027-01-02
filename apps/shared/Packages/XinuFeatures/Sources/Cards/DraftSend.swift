import Foundation
import XinuCards
import XinuProtocol
import XinuSync
import XinuVerify

/// "Send" on a draft (L13b, rule 39). The sheet has the Mac freeze the message, checks on this device that it is the one
/// that stood in the editor, and signs that. Nothing goes without it.
enum DraftSend: CardPart {
  static let id = "drafts.send"
  static let kind = CardKind.draft

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .draft(let draft) = card.body, isOffered(draft, status),
      let request = request(draft)
    else { return [] }
    return [CardAction(id: "send", title: title(draft), style: .main, effect: .sign(request))]
  }

  static func isOffered(_ draft: DraftCard, _ status: CardStatus) -> Bool {
    let state = status.draft ?? draft.state
    guard [.open, .prepared].contains(draft.state), [.open, .prepared].contains(state),
      draft.held != true, draft.undoUntil == nil, draft.handoff == nil,
      draft.x?.mustLook != true, draft.actOnX == nil,
      AfterSend(draft, status) == nil
    else {
      return false
    }
    return switch draft.canSend {
    // The Mac asks once more at each try, and by then it can be unlocked.
    case nil, .ok?, .hostLocked?, .permissionMissing?: true
    default: false
    }
  }

  /// It says so when a message of the same words may have gone already.
  static func title(_ draft: DraftCard) -> LocalizedStringResource {
    draft.earlier.isEmpty && !draft.flags.contains(.youReplied) && draft.mayHaveGone == nil
      ? "Send" : "Send anyway"
  }

  /// What the owner sees, as it is to be frozen: their own words, and the signature block that the card shows. Nil when
  /// there is nothing to send.
  private static func request(_ draft: DraftCard) -> SigningRequest? {
    let words = cutEnds(draft.text)
    guard !words.isEmpty else { return nil }
    var place = draft.target
    if case .mail(var mail) = place, mail.replyTo == nil {
      mail.subject = cutEnds(mail.subject)
      place = .mail(mail)
    }
    return .draft(
      draftId: draft.draftId, rev: draft.rev, target: place, text: words,
      signature: draft.withSignature ? signature(draft.lint) : nil)
  }

  static func signature(_ lint: JSONValue) -> String? {
    guard case .object(let report) = lint, case .string(let block)? = report["signature"],
      !block.isEmpty
    else { return nil }
    return block
  }

  /// Why it could not be made ready, in words for a message.
  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error else { return Words.problem(error) }
    switch body.code {
    case .conflict where body.details?["why"] == .string("already_approved"):
      return "A message from this draft is already approved. It may be on its way."
    case .conflict where body.details?["state"] == .string("sending"):
      // Dispatch and a send with no confirmation have the same draft state.
      return "A message from this draft may already be on its way. Check the conversation."
    case .conflict where body.details?["state"] == .string("sent"):
      return "A message from this draft was already sent."
    case .conflict, .superseded:
      return "This draft has changed. Look at it once more, and then send it."
    case .policyBlocked where body.details?["why"] == .string("x_must_look"):
      return Stage.lookFirst
    case .duplicateUnresolved where body.details?["hold"] != nil:
      return
        "One like this may be on X already. Look there, and say on its card whether it is there."
    case .duplicateUnresolved where body.details?["stands"] != nil:
      return
        "The first post of this order is on X already, so this one was not sent. Tap Send again to post this one as well."
    case .priceUnknown:
      return "It is not known what this costs, so nothing was sent."
    case .policyBlocked where body.details?["why"] == .string("secret"):
      return "There is a password or a key in this message. Take it out to send the rest."
    case .tooLarge:
      return "This is too large. Take out a file or send it by hand."
    case .policyBlocked where body.details?["canSend"] == .string("switched_off"):
      return "Sending is switched off for this account."
    case .invalidArgument where body.details?["field"] == .string("target"):
      return "Check the addresses and files in this draft, then tap Send again."
    case .unsupported:
      return "This cannot be sent from here. You can copy it and send it by hand."
    case .timeout, .toolFailed:
      return "The service did not answer. Check the draft before trying again."
    default: return Words.problem(error)
    }
  }
}
