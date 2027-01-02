import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// The sheets of one card, each with its own question. One Face ID signs all of them.
struct MandatePage: View {
  let model: SigningModel
  let sheets: [VerifiedOffer]
  let leftOut: Int
  let bots: [BotFace]
  let now: Date

  var body: some View {
    if leftOut > 0 {
      SheetWarning(
        leftOut == 1
          ? "1 sheet is left out, because an address on it has letters that can pass for others."
          : "\(leftOut) sheets are left out, because addresses on them have letters that can pass for others."
      )
    }
    ForEach(sheets) { sheet in
      let bot = bots.first { $0.slug == sheet.sheet.bot }
      let name = bot?.name ?? sheet.sheet.bot
      if sheet.id != sheets.first?.id { Hairline().padding(.top, Space.xl) }
      SheetQuestion(question: MandateWords.title(sheet.offer, bot: name, now: now))
      MandateContent(sheet: sheet, bot: name, face: bot, now: now, model: model)
    }
    if !model.changesLimits,
      sheets.contains(where: { $0.fresh.contains { $0.switches?.isEmpty == false } })
    {
      QuietAction(to: Text("Change the limits"), id: "signing.limits") { model.changeLimits() }
        .frame(minHeight: Size.touch)
    }
  }
}

/// One sheet of what a bot may do alone, whole, as it gets signed: what for, how far, what is new and what stays.
struct MandateContent: View {
  let sheet: VerifiedOffer
  let bot: String
  var face: BotFace?
  let now: Date
  /// Beside "Always" the new term stands above with its own limits, and those of a form stand there as its lines.
  var shownAbove: Set<String> = []
  /// Without it nothing on the sheet can be changed here.
  var model: SigningModel?

  private var drawn: MandateBody { sheet.sheet }

  var body: some View {
    if sheet.offer.untrusted == true {
      SheetWarning("The bot had read text from outside when it asked for this.")
    }
    if let signer = MandateWords.signer(sheet.offer, now: now) { SheetWarning(marked: signer) }
    ForEach(sheet.offer.warnings ?? [], id: \.self) { SheetWarning(marked: $0) }
    if let rests = MandateWords.rests(sheet.offer, now: now) {
      Text(verbatim: rests).font(Letters.second).padding(.top, Space.m)
    }
    purpose
    let changes = MandateWords.changes(sheet.offer, now: now)
    if !changes.isEmpty {
      SheetHeading("What changes")
      ForEach(changes) { change in
        Text(MarkedText.attributed(change.words)).exactly().font(Letters.second)
          .fixedSize(horizontal: false, vertical: true).padding(.top, Space.xs)
      }
    }
    let fresh = sheet.fresh.filter { !shownAbove.contains($0.grant.grantId) }
    if !fresh.isEmpty {
      SheetHeading(sheet.offer.baseRevision == 0 ? "Without asking" : "What you sign now")
      ForEach(fresh, id: \.grant.grantId) {
        TermCard(term: $0, sheet: sheet, now: now, model: model)
      }
    }
    if !sheet.staying.isEmpty {
      SheetHeading("Stays as you signed it")
      ForEach(sheet.staying, id: \.grant.grantId) {
        TermCard(term: $0, sheet: sheet, now: now, model: nil)
      }
    }
    limits
  }

  private var purpose: some View {
    Facts {
      SignedFact("For", drawn.purpose)
      if drawn.purposeBy == .bot { SignedFact("Written by", "\(bot), not by you") }
      if let source = drawn.source ?? sheet.offer.source { SignedFact("Came from", source) }
      SignedFact("Who", "\(bot), and no other bot, in \(Words.space(drawn.space))", bot: face)
    }
    .padding(.top, Space.l)
  }

  private var limits: some View {
    VStack(alignment: .leading, spacing: 0) {
      SheetHeading("How far it goes")
      Facts {
        ForEach(MandateWords.reach(drawn.reach)) { SignedFact($0) }
        SignedFact(
          "Spending",
          ([MandateWords.balance(drawn)] + MandateWords.bounds(sheet.offer))
            .joined(separator: "\n"))
        SignedFact("Report", MandateWords.report(drawn.report))
        SignedFact("Without you", MandateWords.away(drawn.awayDays))
        SignedFact("Until", Words.moment(Date(millis: drawn.notAfter), now: now))
      }
    }
  }
}

/// One thing that is allowed. Its bot is that of the sheet, which `verify` made sure of, so it is not said again.
private struct TermCard: View {
  let term: MandateTerm
  let sheet: VerifiedOffer
  let now: Date
  let model: SigningModel?

  private var isNew: Bool { term.digest == nil }

  /// With what the owner turned on, as it will be signed.
  private var grant: GrantBody {
    guard let model, isNew else { return term.grant }
    let on = (term.switches ?? []).filter { model.covers(term, $0) }
    return term.grant(covering: Set(on)) ?? term.grant
  }

  private var changesLimits: Bool {
    model?.changesLimits == true && term.switches?.isEmpty == false
  }

  private var fields: [ActionWords.Field] {
    GrantWords.fields(grant, bot: nil, now: now, saysCovers: !changesLimits).filter {
      $0.id != "Who" && !($0.id == "Until" && grant.notAfter == sheet.sheet.notAfter)
    }
  }

  var body: some View {
    Facts {
      ForEach(fields) { field in
        if field.id == GrantWords.often, let model, isNew, sheet.takesNumber(on: term) {
          MostADay(term: term, model: model)
        } else {
          SignedFact(field)
        }
      }
      if case .contactsGroup = grant.subject {
        SignedFact("In it now", GrantWords.inGroup(term.group))
      }
      if term.helperChecks == true {
        SignedFact("Checked", "Your Mac checks each one itself before it goes")
      }
      if isNew, let used = term.usedToday, used > 0 { SignedFact("Today", "\(used) of it used") }
      if changesLimits, let model {
        // One that is not offered is said too, for it stays as it is.
        ForEach(CoverSwitch.all, id: \.self) { kind in
          CoverSwitch(
            kind: kind, isOffered: term.switches?.contains(kind) == true,
            id: "signing.covers.\(term.grant.grantId).\(kind.rawValue)",
            isOn: Binding(get: { model.covers(term, kind) }, set: { model.set(term, kind, $0) }))
        }
      }
    }
    .padding(.horizontal, Space.card).padding(.vertical, Space.hair)
    .ground(.field)
    .padding(.top, Space.s)
  }
}

/// The number of the day of one new term. Another one is drawn on the sheet by the Mac, and is then read there again.
struct MostADay: View {
  let term: MandateTerm
  let model: SigningModel

  private static let numbers = [1, 2, 3, 5, 10, 20, 50, 100, 200, 500, 1000]

  var body: some View {
    FactRow(Text(verbatim: GrantWords.often)) {
      InlinePill(
        term.grant.perDay.map { "At most \($0) a day" } ?? "Any number a day",
        id: "signing.most.\(term.grant.grantId)"
      ) {
        ForEach(Self.numbers.filter { $0 != term.grant.perDay }, id: \.self) { number in
          Button("At most \(number) a day") {
            Task { await model.setMost(number, on: term) }
          }
        }
      }
      .disabled(model.isSigning || model.isDrawing)
    }
  }
}
