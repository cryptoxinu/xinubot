import Look
import SwiftUI
import XinuCards
import XinuSync

/// Opened from You on both devices. A bot's proposal text never supplies an edit or a record ID.
enum MetricApprovalSurface: Surface {
  static let id = "company_figures"

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any MetricApprovalHost {
      MetricApprovalPage(model: MetricApprovalModel(host: host), stage: context.stage)
    }
  }
}

private struct MetricApprovalPage: View {
  @State var model: MetricApprovalModel
  let stage: Stage

  var body: some View {
    ScrollViewReader { scroll in
      SidePage("Company figures", id: MetricApprovalSurface.id) {
        LazyVStack(alignment: .leading, spacing: Space.l) {
          Text("Your bots can quote a figure only after you approve it.")
            .font(Letters.second).foregroundStyle(Tint.text2).id("figures.start")
          MetricReviews(model: model, stage: stage, inline: false)
        }
        .padding(.horizontal, Space.l).padding(.top, Space.m)
      } tools: {
        RoundButton("Refresh figures", "arrow.clockwise", id: "figures.refresh") {
          Task { await model.load() }
        }
        .disabled(model.isSaving || model.isLoading)
      }
      .onChange(of: model.notice) { _, notice in
        if notice != nil { scroll.scrollTo("figures.start", anchor: .top) }
      }
    }
    .refreshable { await model.load() }
    .task(id: model.host.link.isLive) { await model.load() }
  }
}

/// One open proposal in a talk, its detail, Needs you or Suggestions.
struct MetricProposalView: View {
  let focus: MetricProposal.Focus
  let stage: Stage

  var body: some View {
    if let model = MetricApprovalModel.on(stage, for: focus) {
      InlineMetric(model: model, stage: stage)
        .id(focus.id)
    } else {
      Text("Connect to your Mac to check this figure.").font(Letters.second)
    }
  }
}

private struct InlineMetric: View {
  @State var model: MetricApprovalModel
  let stage: Stage

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      MetricReviews(model: model, stage: stage, inline: true)
    }
    .task(id: model.host.link.isLive) { await model.load() }
  }
}

private struct MetricReviews: View {
  let model: MetricApprovalModel
  let stage: Stage
  let inline: Bool

  var body: some View {
    Group {
      if let notice = model.notice {
        Banner(Text(verbatim: notice)).accessibilityIdentifier("figures.notice")
      }
      if let problem = model.problem {
        Text(verbatim: problem).font(Letters.message).foregroundStyle(Tint.ink)
        WordButton("Try again", id: "figures.retry") { Task { await model.load() } }
      } else if model.isSaving {
        Text("Saving…").font(Letters.second).foregroundStyle(Tint.text2)
      } else if model.isLoading && model.drafts.isEmpty {
        ComingRows("Checking company figures")
      } else if model.drafts.isEmpty, model.notice == nil {
        Text(
          inline
            ? "This figure is no longer waiting for approval."
            : "No figures are waiting for approval."
        )
        .font(Letters.message).foregroundStyle(Tint.ink)
      }
      ForEach(model.drafts, id: \.key) { draft in
        let card = MetricApprovalCard(
          draft: draft,
          history: {
            Task {
              await stage.perform(
                RecordChangesSurface.open([(draft.id, draft.fields.metric)]), card: nil)
            }
          }
        ) { decision in
          Task { await model.decide(decision, on: draft) }
        }
        .id("\(draft.key).\(draft.rev)")
        .disabled(model.isSaving || model.isLoading || !model.host.link.isLive)
        if inline { card } else { card.padding(Space.l).ground(.card) }
      }
    }
  }
}

extension MetricFields {
  var needsDate: Bool { asOf.allSatisfy(\.isWhitespace) }

  var reviewNote: String? {
    needsDate ? "Choose “Change” to add a date before approval." : problem
  }

  /// Let identifiers wrap before an underscore. Marks supplied by the source stay visible.
  var reviewSource: (text: AttributedString, label: String) {
    if source.contains("_"), !MarkedText.hasMarks(source) {
      let wrapped = source.replacingOccurrences(of: "_", with: "\u{200B}_")
      return (AttributedString(wrapped), source)
    }
    let marked = MarkedText.attributed(source.isEmpty ? "Not given" : source)
    return (marked, String(marked.characters))
  }
}

struct MetricApprovalCard: View {
  let draft: MetricDraft
  let history: () -> Void
  let decide: (MetricDraft.Decision) -> Void
  @State private var isEditing = false
  @State private var isRejecting = false

  private var title: LocalizedStringKey {
    if isEditing { return "Change this draft" }
    if isRejecting {
      return draft.rejection == .removeDraft ? "Reject this draft?" : "Reject this change?"
    }
    return draft.fields.problem == nil ? "Approve this figure?" : "Review this figure"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(
        Text(title),
        line: Text(verbatim: Words.space(draft.space))
      )
      .accessibilityAddTraits(.isHeader)
      if isEditing {
        MetricEditor(fields: draft.fields, cancel: { isEditing = false }, decide: decide)
      } else {
        facts
        QuietAction(to: Text(RecordWords.title), id: "proposal.changes", action: history)
        Hairline()
        if isRejecting {
          Text(verbatim: draft.rejection.warning)
            .font(Letters.second).foregroundStyle(Tint.text2)
          Acts(words: {
            WordButton("Cancel", id: "figure.keep") { isRejecting = false }
          }) {
            Pill(
              draft.rejection == .removeDraft ? "Reject draft" : "Reject change",
              id: "figure.remove"
            ) {
              decide(.reject)
            }
          }
        } else {
          let note = draft.fields.reviewNote
          if let note {
            Text(verbatim: note).font(Letters.second).foregroundStyle(Tint.text2)
          }
          Acts {
            WordButton("Reject", id: "figure.reject") { isRejecting = true }
          } words: {
            WordButton("Change", id: "figure.change") { isEditing = true }
          } main: {
            Pill("Approve", id: "figure.approve") { decide(.approve) }
              .disabled(draft.fields.problem != nil)
              .accessibilityHint(Text(verbatim: note ?? "Lets your bots quote this figure."))
          }
        }
      }
    }
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain).accessibilityIdentifier("figure.\(draft.id)")
  }

  private var facts: some View {
    VStack(alignment: .leading, spacing: 0) {
      fact("Metric", draft.fields.metric)
      fact("Period", draft.fields.period)
      FactRow(Text("Figure")) {
        exact(draft.fields.value).font(Letters.lead).monospacedDigit()
      }
      fact("Unit", draft.fields.unit)
      fact("As of", draft.fields.needsDate ? "No date" : draft.fields.asOf)
      FactRow(Text("Source")) {
        let source = draft.fields.reviewSource
        Text(source.text).exactly().accessibilityLabel(Text(verbatim: source.label))
          .fixedSize(horizontal: false, vertical: true)
      }
      fact("Previously approved", draft.previous ?? "None for this period")
    }
  }

  private func fact(_ name: LocalizedStringKey, _ text: String) -> some View {
    FactRow(Text(name)) { exact(text) }
  }

  private func exact(_ text: String) -> some View {
    Text(MarkedText.attributed(text.isEmpty ? "Not given" : text)).exactly()
      .fixedSize(horizontal: false, vertical: true)
  }
}

private struct MetricEditor: View {
  let original: MetricFields
  let cancel: () -> Void
  let decide: (MetricDraft.Decision) -> Void
  @State private var fields: MetricFields

  init(
    fields: MetricFields, cancel: @escaping () -> Void,
    decide: @escaping (MetricDraft.Decision) -> Void
  ) {
    original = fields
    self.cancel = cancel
    self.decide = decide
    _fields = State(initialValue: fields)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      field("Metric", $fields.metric, id: "metric")
      field("Period", $fields.period, id: "period")
      field("Figure", $fields.value, id: "value")
      field("Unit", $fields.unit, id: "unit")
      field("As of", $fields.asOf, id: "date")
      field("Source", $fields.source, id: "source")
      Text(verbatim: fields.problem ?? "Saving leaves this figure as a draft.")
        .font(Letters.second).foregroundStyle(Tint.text2)
      Acts(words: {
        WordButton("Cancel", id: "figure.cancel", action: cancel)
      }) {
        Pill("Save draft", id: "figure.save") { decide(.change(fields)) }
          .disabled(fields.problem != nil || fields.changes(from: original).isEmpty)
      }
    }
  }

  private func field(_ name: LocalizedStringKey, _ text: Binding<String>, id: String) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(name).font(Letters.small).foregroundStyle(Tint.text2).accessibilityHidden(true)
      TextField(name, text: text, axis: .vertical)
        .font(Letters.message).autocorrectionDisabled().entryLook()
        .accessibilityLabel(Text(name)).accessibilityIdentifier("figure.edit.\(id)")
    }
  }
}
