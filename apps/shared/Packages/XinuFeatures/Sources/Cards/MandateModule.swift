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
        id: "review", title: "Review", style: .main, effect: .sign(.mandate(sheets))), dismiss,
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if case .success(let sheets) = model.sheets {
        ForEach(sheets) { sheet in
          let bot = context.bot.slug == sheet.sheet.bot ? context.bot.name : sheet.sheet.bot
          Text(MarkedText.attributed(MandateWords.title(sheet.offer, bot: bot, now: .now)))
            .font(Letters.strong).exactly()
          Text(MarkedText.attributed(sheet.sheet.purpose)).font(Letters.text).exactly()
          Text(verbatim: MandateWords.balance(sheet.sheet)).font(Letters.note)
            .foregroundStyle(Tint.quiet)
          if let rests = MandateWords.rests(sheet.offer, now: .now) {
            Text(verbatim: rests).font(Letters.text)
          }
        }
      } else {
        NoteLine(
          symbol: "exclamationmark.octagon.fill",
          text: Text("This sheet does not hold what it says, so it cannot be signed."),
          tint: Tint.bad)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}
