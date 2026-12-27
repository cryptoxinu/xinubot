import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What the app reads of a change that waits for the owner's yes.
enum TrackerProposal {
  /// The rows that it would change.
  static func records(of proposal: ProposalRecord) -> [RecordId] {
    if case .array(let all)? = SuggestionWords.source(proposal, "records") {
      return all.compactMap { if case .string(let id) = $0 { id } else { nil } }
    }
    guard case .object(let metric)? = SuggestionWords.source(proposal, "metric"),
      case .string(let id)? = metric["recordId"]
    else { return [] }
    return [id]
  }
}

/// A change of this row that somebody proposed, with the words that it is drawn from, and the answer to it.
struct TrackerWaiting: View {
  let proposal: ProposalRecord
  let model: TrackerModel
  /// It has the one black button of the page.
  let isMain: Bool
  let go: (ActionEffect) -> Void
  @Environment(\.botFaces) private var faces

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text("A change waits for your yes").font(Letters.lead).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      WholeChange(text: proposal.diff)
      if let words = SuggestionWords.tainted(proposal) {
        NoteLine(symbol: "exclamationmark.triangle", text: Text(MarkedText.attributed(words)))
      }
      Text(verbatim: SuggestionWords.origin(proposal, now: .now, name: name))
        .font(Letters.small).foregroundStyle(Tint.text2)
      if let problem = model.waitingProblem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("tracker.waiting.problem")
      }
      if model.isFigures {
        // A figure is checked against its source on a card of its own.
        QuietAction(to: Text("Check this figure"), id: "tracker.waiting.figure") {
          go(.open(surface: MetricApprovalSurface.id, [:]))
        }
      } else if proposal.diffBlob != nil {
        // Nobody says yes to what they could not read.
        Text("This is only the start of it. Read all of it in Suggestions, and answer there.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("tracker.waiting.long")
      } else {
        Acts(words: {
          WordButton("Decline", id: "tracker.waiting.decline") { decide(false) }.disabled(!isOpen)
          if !isMain {
            WordButton("Keep", .ink, id: "tracker.waiting.keep") { decide(true) }.disabled(!isOpen)
          }
        }) {
          if isMain {
            Pill("Keep", id: "tracker.waiting.keep") { decide(true) }.disabled(!isOpen)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("tracker.waiting.\(proposal.id)")
  }

  private var isOpen: Bool { model.host.link.isLive && !model.isDeciding }

  private func decide(_ keeps: Bool) { Task { await model.decide(proposal, keeps: keeps) } }

  private func name(_ bot: Slug) -> String {
    faces.first { $0.slug == bot }?.name ?? Words.space(bot)
  }
}
