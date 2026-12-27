import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// Sheets of what a bot may do alone. Only a small row: what is allowed is read and signed on the signing sheet.
public enum MandateModule: CardModule {
  public static let kind = CardKind.mandate

  public struct Model: Sendable {
    /// As the card has them, also where they cannot be signed.
    let offers: [MandateOffer]
    let sheets: Result<[VerifiedOffer], VerifyError>
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .mandate(let body) = card.body else { throw WrongBody() }
    return Model(
      offers: body.offers,
      sheets: Result { () throws(VerifyError) in try verify(mandates: card) })
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    // What rests already is over with this answer. A sheet that still counts goes on until its end.
    let resting = model.offers.count(where: { MandateWords.rests($0, now: status.now) != nil })
    let dismiss = CardAction(
      id: "dismiss", title: resting == 0 ? "Not now" : resting == 1 ? "End it" : "End them",
      effect: .answer(CardAnswerBody(action: "dismiss")), ends: resting > 0)
    guard case .success(let sheets) = model.sheets else { return [dismiss] }
    return [
      CardAction(
        id: "review", title: "\(MandateWords.act(sheets.map(\.offer)))", style: .main,
        effect: .sign(.mandate(sheets))), dismiss,
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.card) {
      if case .success(let sheets) = model.sheets {
        ForEach(sheets) { sheet in
          let bot = context.bot.slug == sheet.sheet.bot ? context.bot.name : sheet.sheet.bot
          VStack(alignment: .leading, spacing: Space.xs) {
            Text(
              MarkedText.attributed(
                MandateWords.title(sheet.offer, bot: bot, now: context.status.now))
            )
            .font(Letters.question).exactly().accessibilityAddTraits(.isHeader)
            Text(MarkedText.attributed(sheet.sheet.purpose)).font(Letters.message).exactly()
            Text(
              verbatim: MandateWords.rests(sheet.offer, now: context.status.now)
                .map { "\($0) \(MandateWords.afterEnd(bot: bot))" }
                ?? MandateWords.balance(sheet.sheet)
            )
            .font(Letters.small).foregroundStyle(Tint.text2)
          }
          .fixedSize(horizontal: false, vertical: true)
        }
      } else {
        NoteLine(
          symbol: "exclamationmark.triangle",
          text: Text(
            "Something in this request does not match, so you cannot approve it."),
          tint: Tint.danger)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}
