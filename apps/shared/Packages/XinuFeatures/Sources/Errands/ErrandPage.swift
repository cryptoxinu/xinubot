import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// The sheet of a form, whole, as it gets signed: where it is typed, every line with its source, what else may leave and
/// what the bot could do before.
struct ErrandPage: View {
  let errand: VerifiedErrand
  let bots: [BotFace]
  let now: Date

  private var record: ErrandRecord { errand.record }

  var body: some View {
    let bot = bots.first { $0.slug == errand.offer.sheet.bot }
    let name = bot?.name ?? errand.offer.sheet.bot
    SheetQuestion(
      question: errand.sends ? "Fill in this form and send it?" : "Fill in this form?",
      place: ErrandWords.site(record.instruction.site))
    if let words = ErrandWords.obligation(record.obligation) { SheetWarning(marked: words) }
    if record.puzzle {
      SheetWarning("This form ends with a check that only you can do, so it waits for you there.")
    }
    if let again = record.again {
      SheetWarning(
        again.ticked
          ? "You sent this form before, or nobody knows whether you did. It is sent again."
          : "You sent this form before, or nobody knows whether you did. It is not sent again.")
    }
    Facts {
      SignedFact("For", record.instruction.purpose)
      SignedFact("Address", record.instruction.address)
      SignedFact("Typed into", record.receives.joined(separator: "\n"))
      if let carries = record.carries {
        SignedFact("Sent to", carries.to.joined(separator: "\n"))
        if let words = ErrandWords.pressed(carries) { SignedFact("Button", words) }
        if let words = ErrandWords.along(carries) { SignedFact("Sent along", words) }
      }
      if let money = record.money { SignedFact("About money", ErrandWords.money(money)) }
      if let words = ErrandWords.scripts(record.scripts) { SignedFact("Also there", words) }
      SignedFact("Who", "\(name), and no other bot", bot: bot)
    }
    .padding(.top, Space.l)
    if let changes = record.changes, !changes.isEmpty {
      SheetHeading("New since you signed")
      ForEach(Array(changes.enumerated()), id: \.offset) { _, change in
        words(ErrandWords.change(change))
      }
    }
    ErrandLines(lines: record.lines)
    if !record.consents.isEmpty {
      SheetHeading("You agree to")
      ForEach(record.consents, id: \.field) { consent in
        words([consent.label, consent.link].compactMap(\.self).joined(separator: "\n"))
      }
    }
    SheetHeading("How far it goes")
    ForEach(ErrandWords.later(record.later), id: \.self) { words($0) }
    words(ErrandWords.sending(errand))
    words(ErrandWords.reaches)
    Facts { SignedFact("Limit", ErrandWords.limit(record.limit, now: now)) }
      .padding(.top, Space.s)
    SheetHeading(MandateWords.place(errand.offer, bot: name))
    MandateContent(
      sheet: errand.offer, bot: name, face: bot, now: now,
      shownAbove: Set(errand.offer.fresh.map(\.grant.grantId)))
  }

  private func words(_ text: String) -> some View {
    Text(MarkedText.attributed(text)).exactly().font(Letters.second)
      .fixedSize(horizontal: false, vertical: true).padding(.top, Space.xs)
  }
}

/// Every line of a form, page by page: the name that the page gives it, what goes in, and where that comes from.
struct ErrandLines: View {
  let lines: [ErrandLine]

  private var pages: [Int] { Set(lines.map(\.page)).sorted() }

  var body: some View {
    ForEach(pages, id: \.self) { page in
      SheetHeading(pages.count == 1 ? "What goes in" : "What goes in, page \(page)")
      Facts {
        ForEach(lines.filter { $0.page == page }, id: \.field) { ErrandLineRow(line: $0) }
      }
    }
  }
}

struct ErrandLineRow: View {
  let line: ErrandLine

  var body: some View {
    FactRow(Text(MarkedText.attributed(line.label)).exactly()) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(ErrandWords.shown(line))).exactly()
          .fixedSize(horizontal: false, vertical: true)
        Text(MarkedText.attributed(ErrandWords.source(line.source))).exactly()
          .font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
        if line.held {
          Text("Look at this one: the page may mean something else.")
            .font(Letters.small).foregroundStyle(Tint.danger)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }
}
