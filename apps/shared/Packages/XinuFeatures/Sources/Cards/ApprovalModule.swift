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
    let run: RunId?
    let check: Result<VerifiedApproval, VerifyError>
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .approval(let body) = card.body else { throw WrongBody() }
    let check = Result { () throws(VerifyError) in
      do { return try verify(card) } catch let error as VerifyError { throw error } catch {
        throw .unreadableContent
      }
    }
    return Model(body: body, thread: card.threadId, card: card.id, run: card.runId, check: check)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let deny = CardAction(
      id: "deny", title: "Not now",
      effect: .queue(
        Mutation(
          kind: .denial, route: "POST /actions/\(model.body.actionId)/decision",
          body: ["decision": .string("deny")], expiresAt: model.body.expiresAt,
          threadId: model.thread, cardId: model.card)))
    let expired = Date(millis: model.body.expiresAt)
    let again = CardAction(
      id: "ask_again", title: "Ask again", style: .main,
      effect: .answer(CardAnswerBody(action: "ask_again")), afterExpiry: true)
    let late =
      (status.now.timeIntervalSince(expired) < askAgainFor ? [again] : [])
      + stop(model, status)
    guard case .success(let approval) = model.check, approval.payloadText != nil,
      approval.choices.contains(where: { $0 != .deny && $0 != .never })
    else { return [deny] + late }
    let review = CardAction(
      id: "review",
      title: !status.canApprove
        ? "Review"
        : approval.earlier.isEmpty ? "\(ActionWords.act(approval.content))" : "Send anyway",
      style: .main, effect: .sign(.decision(approval, .once)))
    return [review, deny] + late
  }

  /// The owner said no here when another device had said yes already. What that let begin can be stopped until it is done
  /// (L35, rule 24).
  private static func stop(_ model: Model, _ status: CardStatus) -> [CardAction] {
    guard status.saidNo, let run = model.run,
      [nil, .proposed, .approved].contains(status.action)
    else { return [] }
    return [
      CardAction(
        id: "stop_run", title: "Stop the run", style: .destructive,
        effect: .queue(
          Mutation(kind: .cancel, route: "POST /runs/\(run)/cancel", threadId: model.thread)),
        afterAnswer: true)
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    ApprovalRow(model: model, status: context.status)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    ApprovalRow(model: model, status: context.status)
  }
}

/// The question of the app, the place, and what it is about.
private struct ApprovalRow: View {
  let model: ApprovalModule.Model
  let status: CardStatus
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      head
      switch model.check {
      case .success(let approval): act(approval)
      case .failure(.payloadNeeded):
        problem("This is too long to be shown in full, so it cannot be signed here.")
      case .failure:
        problem("What would be done does not match what was asked. It cannot be signed.")
      }
    }
  }

  @ViewBuilder private var head: some View {
    if status.state == .expired {
      Text("Request expired").font(Letters.question).accessibilityAddTraits(.isHeader)
        .fixedSize(horizontal: false, vertical: true).padding(.bottom, Space.xs)
    } else if status.state == .open {
      // The clock of the app may run ahead of the one of this device, so it counts from what the card was told.
      let ahead = status.now.timeIntervalSinceNow
      SealLine(words: "Needs you", until: Date(millis: model.body.expiresAt)) {
        Date(timeIntervalSinceNow: ahead)
      }
      .padding(.bottom, Space.s)
    }
  }

  @ViewBuilder private func act(_ approval: VerifiedApproval) -> some View {
    let content = approval.content
    if status.state == .expired {
      Text(MarkedText.attributed(ActionWords.title(content))).exactly().font(Letters.message)
        .foregroundStyle(Tint.text2)
    } else {
      Text(ActionWords.question(content)).exactly().font(Letters.question)
        .accessibilityAddTraits(.isHeader)
    }
    if content.tool == "computer", case .string(let picture)? = content.target["screenPicture"] {
      MacConfirmationPicture(encoded: picture)
    }
    if let place = ActionWords.place(content.target) {
      Text(address: MarkedText.attributed(place.words)).font(Letters.message.medium)
    }
    if let words = approval.vault.map(UseWords.item) ?? ActionWords.excerpt(approval.payloadText) {
      // One word, such as the account of a sign-in, is a name and not the beginning of a text, so all of it stands here.
      let isName = !words.contains(where: \.isWhitespace)
      HStack(spacing: Space.m) {
        Tile(ActionWords.symbol(content), isSmall: true)
        Text(address: MarkedText.attributed(words)).font(Letters.second)
          .lineLimit(isName || textSize.isAccessibilitySize ? nil : 3)
      }
      .padding(.top, Space.m)
    }
    if let words = approval.vault.flatMap(UseWords.elsewhere) {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text(address: MarkedText.attributed(words)),
        tint: Tint.danger
      )
      .padding(.top, Space.m)
    }
    if approval.vault != nil, !approval.choices.contains(.once) {
      problem(LocalizedStringKey(UseWords.notNow))
    }
    if !approval.earlier.isEmpty {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text("An earlier copy may have gone"),
        tint: Tint.danger
      )
      .padding(.top, Space.m)
    }
  }

  private func problem(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second).foregroundStyle(Tint.danger)
      .fixedSize(horizontal: false, vertical: true)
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
      id: "dismiss", title: model.grants.count == 1 ? "Let it end" : "Let them end",
      effect: .answer(CardAnswerBody(action: "dismiss")), ends: true)
    guard !model.grants.isEmpty else { return [dismiss] }
    return [
      CardAction(
        id: "review", title: "Renew", style: .main, effect: .sign(.renewal(model.card))), dismiss,
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("^[\(model.grants.count) permission](inflect: true) ending soon").font(Letters.question)
        .accessibilityAddTraits(.isHeader)
      ForEach(Array(model.grants.enumerated()), id: \.offset) { _, grant in
        RenewalLine(grant: grant.body)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}

struct RenewalLine: View {
  let grant: GrantBody
  var earlierEnd: String?

  var body: some View {
    let end = earlierEnd.map { "\nUntil \($0)" } ?? ""
    NoteLine(
      symbol: "clock.arrow.circlepath",
      text: Text(address: MarkedText.attributed(GrantWords.renewalSummary(grant) + end)))
  }
}
