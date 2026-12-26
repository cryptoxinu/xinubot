import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// Sheets of what a bot may do alone. Only a small row: what is allowed is read and signed on the signing sheet.
public enum MandateModule: CardModule {
  public static let kind = CardKind.mandate

  public struct Model: Sendable {
    let sheets: Result<[VerifiedOffer], VerifyError>
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .mandate = card.body else { throw WrongBody() }
    return Model(
      sheets: Result { () throws(VerifyError) in try verify(mandates: card) })
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let dismiss = CardAction(
      id: "dismiss", title: "Not now", effect: .answer(CardAnswerBody(action: "dismiss")))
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
                .map { "\($0) \(MandateWords.endsForGood)" } ?? MandateWords.balance(sheet.sheet)
            )
            .font(Letters.small).foregroundStyle(Tint.text2)
          }
          .fixedSize(horizontal: false, vertical: true)
        }
      } else {
        NoteLine(
          symbol: "exclamationmark.triangle",
          text: Text("This sheet does not hold what it says, so it cannot be signed."),
          tint: Tint.danger)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}
