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

  /// What the page of one row can say of a proposal, and what an answer there is about.
  enum Part: Equatable {
    /// It is about this row alone.
    case whole
    /// It is about several rows, and these are the words about this one. The others go on waiting.
    case row(String)
    /// It is about several rows and can only be answered at once, so not where one of them stands.
    case elsewhere
  }

  static func part(of proposal: ProposalRecord, for record: RecordId) -> Part {
    guard Set(records(of: proposal)).count > 1 else { return .whole }
    guard case .array(let places)? = SuggestionWords.source(proposal, "rows") else {
      return .elsewhere
    }
    let lines = proposal.diff.split(separator: "\n", omittingEmptySubsequences: false)
    var own: [String] = []
    for case .object(let place) in places where place["record"] == .string(record) {
      guard case .integer(let from)? = place["from"], case .integer(let count)? = place["lines"],
        from >= 0, count > 0, from < lines.count, count <= Int64(lines.count) - from
      else { return .elsewhere }
      own.append(lines[Int(from)..<Int(from + count)].joined(separator: "\n"))
    }
    return own.isEmpty ? .elsewhere : .row(own.joined(separator: "\n\n"))
  }
}

/// A change of this row that somebody proposed, with the words that it is drawn from, and the answer to it.
struct TrackerWaiting: View {
  let proposal: ProposalRecord
  let record: RecordId
  let model: TrackerModel
  /// It has the one black button of the page.
  let isMain: Bool
  let go: (ActionEffect) -> Void
  @Environment(\.botFaces) private var faces

  var body: some View {
    let part = TrackerProposal.part(of: proposal, for: record)
    VStack(alignment: .leading, spacing: Space.m) {
      Text("A change waits for your yes").font(Letters.lead).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      if case .row(let words) = part {
        WholeChange(text: words)
      } else {
        WholeChange(text: proposal.diff)
      }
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
      } else if part == .elsewhere {
        Text("This is about several rows at once. Answer it in Suggestions.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("tracker.waiting.several")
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

  private func decide(_ keeps: Bool) {
    Task { await model.decide(proposal, for: record, keeps: keeps) }
  }

  private func name(_ bot: Slug) -> String {
    faces.first { $0.slug == bot }?.name ?? Words.space(bot)
  }
}
