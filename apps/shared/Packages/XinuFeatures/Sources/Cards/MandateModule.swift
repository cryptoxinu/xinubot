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
      id: "dismiss",
      title: resting == 0 ? "Not now" : resting == 1 ? "End permission" : "End permissions",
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
            if context.status.state == .open, MandateWords.isRenewal(sheet.offer) {
              MandateRenewal(sheet: sheet, bot: bot)
            }
            Text(
              MarkedText.attributed(
                MandateWords.rests(sheet.offer, now: context.status.now)
                  .map { "\($0) \(MandateWords.afterEnd(bot: bot))" }
                  ?? MandateWords.balance(sheet.sheet))
            )
            .exactly().font(Letters.small).foregroundStyle(Tint.text2)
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

/// The card previews the terms. The signing sheet lists all of them, with their individual limits.
private struct MandateRenewal: View {
  let sheet: VerifiedOffer
  let bot: String
  @Environment(\.locale) private var locale
  @Environment(\.timeZone) private var timeZone

  var body: some View {
    let format = Date.FormatStyle(
      date: .abbreviated, time: .shortened, locale: locale, timeZone: timeZone)
    let terms = sheet.offer.terms
    // The sheet cannot keep an action available after its own permission ends.
    let latest = terms.map(\.grant.notAfter).max() ?? sheet.sheet.notAfter
    let until = min(sheet.sheet.notAfter, latest)
    let end = Date(millis: until).formatted(format)
    let shown = terms.prefix(2)
    VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed("If you sign, \(bot) can act without asking until \(end)."))
        .exactly().font(Letters.second)
      ForEach(shown, id: \.grant.grantId) { term in
        let limit = term.grant.notAfter
        RenewalLine(
          grant: term.grant,
          earlierEnd: limit < until ? Date(millis: limit).formatted(format) : nil)
      }
      if terms.count > shown.count {
        Text("And \(terms.count - shown.count) more")
          .font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
    .padding(.vertical, Space.xs)
  }
}
