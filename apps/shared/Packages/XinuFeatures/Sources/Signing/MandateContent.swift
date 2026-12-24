import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// One sheet of what a bot may do alone, whole, as it gets signed: what for, how far, what is new and what stays.
struct MandateContent: View {
  let sheet: VerifiedOffer
  let bot: String
  let now: Date
  /// Beside "from now on" the new term stands above with its switches.
  var shownAbove: String?
  /// Without it a new term says in words what it covers.
  var isOn: ((MandateTerm, GrantSwitch) -> Binding<Bool>)?

  private var drawn: MandateBody { sheet.sheet }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if sheet.offer.untrusted == true {
        SheetWarning("The bot had read text from outside when it asked for this.")
      }
      purpose
      let changes = MandateWords.changes(sheet.offer, now: now)
      if !changes.isEmpty { list("What changes", changes.map(\.words)) }
      let fresh = sheet.fresh.filter { $0.grant.grantId != shownAbove }
      if !fresh.isEmpty {
        VStack(alignment: .leading, spacing: Space.s) {
          heading(sheet.offer.baseRevision == 0 ? "Allowed without asking" : "What you sign now")
          ForEach(fresh, id: \.grant.grantId) { term in
            GrantPanel(grant: term.grant, bot: bot, now: now, saysCovers: isOn == nil) {
              if term.helperChecks == true {
                Text("Your Mac checks each one itself before it goes.").font(Letters.note)
                  .foregroundStyle(Tint.quiet)
              }
              if let used = term.usedToday, used > 0 {
                Text("\(used) of it used today").font(Letters.note).foregroundStyle(Tint.quiet)
              }
              if let isOn {
                ForEach(term.switches ?? [], id: \.self) { kind in
                  Toggle(GrantWords.sentence(kind), isOn: isOn(term, kind))
                    .accessibilityIdentifier(
                      "signing.covers.\(term.grant.grantId).\(kind.rawValue)")
                }
              }
            }
          }
        }
      }
      if !sheet.staying.isEmpty {
        VStack(alignment: .leading, spacing: Space.s) {
          heading("Stays as you signed it")
          ForEach(sheet.staying, id: \.grant.grantId) { term in
            GrantPanel(grant: term.grant, bot: bot, now: now, saysCovers: true)
          }
        }
      }
      let reach = MandateWords.reach(drawn.reach)
      if !reach.isEmpty {
        Panel { ForEach(reach) { SignedField(field: $0) } }
      }
      limits
    }
  }

  private var purpose: some View {
    Panel {
      SignedField(name: "What it is for", value: drawn.purpose)
      if drawn.purposeBy == .bot {
        Text("The bot wrote this line.").font(Letters.note).foregroundStyle(Tint.quiet)
      }
      if let source = drawn.source ?? sheet.offer.source {
        SignedField(name: "Where it came from", value: source)
      }
      SignedField(name: "Bot", value: "\(bot), in \(Words.space(drawn.space))")
    }
  }

  private var limits: some View {
    Panel {
      SignedField(name: "Spending", value: MandateWords.balance(drawn.balance))
      ForEach(MandateWords.bounds(sheet.offer), id: \.self) { line in
        Text(verbatim: line).font(Letters.note).foregroundStyle(Tint.quiet)
      }
      SignedField(name: "Report", value: MandateWords.report(drawn.report))
      SignedField(name: "Without you", value: MandateWords.away(drawn.awayDays))
      SignedField(name: "Ends", value: Words.moment(Date(millis: drawn.notAfter), now: now))
    }
  }

  private func heading(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.strong).accessibilityAddTraits(.isHeader)
  }

  private func list(_ title: LocalizedStringKey, _ lines: [String]) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      heading(title)
      Panel {
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
          Text(MarkedText.attributed(line)).exactly()
        }
      }
    }
  }
}
