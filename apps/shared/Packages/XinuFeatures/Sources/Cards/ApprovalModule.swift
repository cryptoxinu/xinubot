import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuVerify

/// Only a small row. What is approved is read and signed on the signing sheet.
public enum ApprovalModule: CardModule {
  public static let kind = CardKind.approval
  static let askAgainFor: TimeInterval = 24 * 60 * 60

  public struct Model: Sendable {
    let body: ApprovalCard
    let thread: ThreadId
    let card: CardId
    let check: Result<VerifiedApproval, VerifyError>
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .approval(let body) = card.body else { throw WrongBody() }
    let check = Result { () throws(VerifyError) in
      do { return try verify(card) } catch let error as VerifyError { throw error } catch {
        throw .unreadableContent
      }
    }
    return Model(body: body, thread: card.threadId, card: card.id, check: check)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let deny = CardAction(
      id: "deny", title: "Deny",
      effect: .queue(
        Mutation(
          kind: .denial, route: "POST /actions/\(model.body.actionId)/decision",
          body: ["decision": .string("deny")], expiresAt: model.body.expiresAt,
          threadId: model.thread, cardId: model.card)))
    let expired = Date(millis: model.body.expiresAt)
    let again = CardAction(
      id: "ask_again", title: "Ask again", style: .main,
      effect: .answer(CardAnswerBody(action: "ask_again")), afterExpiry: true)
    let late = status.now.timeIntervalSince(expired) < askAgainFor ? [again] : []
    guard case .success(let approval) = model.check, approval.payloadText != nil,
      approval.choices.contains(where: { $0 != .deny && $0 != .never })
    else { return [deny] + late }
    let review = CardAction(
      id: "review", title: "Review", style: .main, effect: .sign(.decision(approval, .once)))
    return [review, deny] + late
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    ApprovalRow(model: model)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    ApprovalRow(model: model)
  }
}

private struct ApprovalRow: View {
  let model: ApprovalModule.Model

  var body: some View {
    switch model.check {
    case .success(let approval):
      VStack(alignment: .leading, spacing: Space.s) {
        Text(ActionWords.title(approval.content)).font(Letters.message.semibold)
        if let line = ActionWords.brief(approval.content.target) {
          Text(MarkedText.attributed(line)).font(Letters.second).lineLimit(2).exactly()
        }
        if let words = ActionWords.excerpt(approval.payloadText) {
          Text(MarkedText.attributed(words)).font(Letters.second).foregroundStyle(Tint.text2)
            .lineLimit(3)
        }
        if !approval.earlier.isEmpty {
          NoteLine(
            symbol: "exclamationmark.triangle.fill", text: Text("An earlier copy may have gone"),
            tint: Tint.danger)
        }
      }
    case .failure(.payloadNeeded):
      problem("This is too long to be shown in full, so it can only be denied here.")
    case .failure:
      problem("What would be done does not match what was asked. It can only be denied.")
    }
  }

  private func problem(_ words: LocalizedStringKey) -> some View {
    NoteLine(symbol: "exclamationmark.octagon.fill", text: Text(words), tint: Tint.danger)
  }
}

public enum GrantRenewalModule: CardModule {
  public static let kind = CardKind.grantRenewal

  public struct Model: Sendable {
    let card: CardRecord
    let grants: [GrantRenewal]
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .grantRenewal(let body) = card.body else { throw WrongBody() }
    return Model(card: card, grants: body.grants)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let dismiss = CardAction(
      id: "dismiss", title: "Let them end", effect: .answer(CardAnswerBody(action: "dismiss")))
    guard !model.grants.isEmpty else { return [dismiss] }
    return [
      CardAction(
        id: "review", title: "Review", style: .main, effect: .sign(.renewal(model.card))), dismiss,
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("^[\(model.grants.count) permission](inflect: true) ending soon").font(
        Letters.message.semibold)
      ForEach(Array(model.grants.enumerated()), id: \.offset) { _, grant in
        NoteLine(
          symbol: "clock.arrow.circlepath",
          text: Text(
            MarkedText.attributed(
              "\(GrantWords.what(grant.body)) \(GrantWords.subject(grant.body.subject))")))
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}
