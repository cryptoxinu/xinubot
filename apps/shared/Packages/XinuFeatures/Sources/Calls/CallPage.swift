import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// The sheet of one call, whole, as it gets signed: who is called, what is said and what is not, how long and for how much.
struct CallPage: View {
  let call: VerifiedCall
  let now: Date

  private var sheet: CallSheet { call.sheet }

  var body: some View {
    SheetQuestion(
      question: "Call \(sheet.business)?", place: CallWords.number(sheet.number))
    if !call.changes.isEmpty {
      SheetHeading("New since the sheet before")
      ForEach(Array(call.changes.enumerated()), id: \.offset) { _, change in words(change) }
    }
    SheetHeading("What is said first, word for word")
    words(sheet.opening)
    Facts {
      SignedFact("About", CallWords.about(sheet.about))
      SignedFact("It asks", sheet.asks)
      SignedFact("It may tell", CallWords.list(sheet.tells))
      SignedFact("It may agree to", CallWords.list(sheet.mayAgree))
      SignedFact("They call back", CallWords.number(sheet.callback.number))
    }
    .padding(.top, Space.l)
    SheetHeading("The number")
    Facts {
      SignedFact("Stands on", sheet.facts.page)
      SignedFact("Kind", CallWords.kind)
      SignedFact("Open", CallWords.hours(sheet.hours))
    }
    SheetHeading("How far it goes")
    Facts {
      SignedFact("At most", CallWords.longest(sheet.mostSeconds))
      SignedFact("Costs up to", CallWords.most(sheet.mostMicro))
      if let paid = CallWords.lookUps(call.lookUps) { SignedFact("Paid already", paid) }
      SignedFact("Dialled", "Until \(Words.moment(Date(millis: sheet.until), now: now))")
    }
    words(CallWords.once)
    words(CallWords.kept)
    TechnicalDetails(id: "call.details") {
      Facts {
        SignedFact("Phone service", sheet.service.accountId)
        SignedFact("Its connection", String(sheet.service.generation))
        SignedFact(
          "Number proved", Words.moment(Date(millis: sheet.callback.provedAt), now: now))
        SignedFact("Call", sheet.actionId)
      }
    }
  }

  private func words(_ text: String) -> some View {
    Text(address: MarkedText.attributed(text)).font(Letters.second)
      .fixedSize(horizontal: false, vertical: true).padding(.top, Space.xs)
  }
}
