import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The numbers of one piece of work as sentences, with a pill for each that can be another one.
struct MandateEditor: View {
  @Binding var edit: MandateEdit
  let now: Date
  let leave: () -> Void
  let keep: () -> Void

  private var id: String { edit.mandate.mandateId }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(edit.mandate.terms, id: \.grant.grantId) { term in
        if !MandateEdit.numbers(for: term).isEmpty { number(term) }
      }
      if !edit.mandate.everyday { money }
      Sentence {
        Text("It")
        InlinePill(MandateWords.report(edit.report), id: "mandates.edit.report") {
          ForEach(MandateView.Report.known.filter { $0 != edit.report }, id: \.rawValue) { report in
            Button(MandateWords.report(report)) { edit.report = report }
          }
        }
      }
      Sentence {
        Text("It stops when you have not been here for")
        InlinePill(MandateWords.days(edit.awayDays), id: "mandates.edit.away") {
          ForEach(MandateEdit.days.filter { $0 != edit.awayDays }, id: \.self) { days in
            Button(MandateWords.days(days)) { edit.awayDays = days }
          }
        }
      }
      Sentence {
        Text("It ends")
        InlinePill(day(edit.notAfter), id: "mandates.edit.end") {
          ForEach(MandateEdit.ends, id: \.days) { end in
            Button(end.words) {
              edit.notAfter = now.addingTimeInterval(Double(end.days) * 24 * 60 * 60).millis
            }
          }
        }
      }
      Text(
        edit.needsSignature
          ? "This is more than you signed. It holds once you sign it."
          : "Less than you signed holds at once."
      )
      .font(Letters.small).foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
      .accessibilityIdentifier("mandates.edit.says")
      Acts {
        WordButton("Leave it", .quiet, id: "mandates.edit.leave", action: leave)
      } main: {
        Pill(edit.needsSignature ? "Look at it" : "Keep", id: "mandates.edit.keep", action: keep)
          .disabled(!edit.isChanged)
      }
    }
    .font(Letters.message).foregroundStyle(Tint.ink)
    .accessibilityElement(children: .contain).accessibilityIdentifier("mandates.edit.\(id)")
  }

  private func number(_ term: MandateTermView) -> some View {
    let most = edit.perDay[term.grant.grantId]
    return VStack(alignment: .leading, spacing: 0) {
      Text(MarkedText.attributed(MandateWords.what(term))).exactly()
      InlinePill(MandateWords.often(most), id: "mandates.edit.most.\(term.grant.grantId)") {
        ForEach(MandateEdit.numbers(for: term).filter { $0 != most }, id: \.self) { number in
          Button(MandateWords.often(number)) { edit.set(number, on: term) }
        }
      }
    }
    .padding(.bottom, Space.xs)
  }

  private var money: some View {
    Sentence {
      Text("It may spend")
      InlinePill("\(MandateWords.money(edit.dayMicro)) a day", id: "mandates.edit.day") {
        ForEach(MandateEdit.amounts.filter { $0 != edit.dayMicro }, id: \.self) { micro in
          Button("\(MandateWords.money(micro)) a day") { edit.set(day: micro) }
        }
      }
      Text("and")
      InlinePill("\(MandateWords.money(edit.monthMicro)) a month", id: "mandates.edit.month") {
        ForEach(MandateEdit.amounts.filter { $0 != edit.monthMicro }, id: \.self) { micro in
          Button("\(MandateWords.money(micro)) a month") { edit.set(month: micro) }
        }
      }
    }
  }

  private func day(_ at: Millis) -> String {
    "on \(Date(millis: at).formatted(date: .long, time: .omitted))"
  }
}
