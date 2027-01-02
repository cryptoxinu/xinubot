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

  /// The one main act of the card. Approval is not offered, not even switched off, until it can go through.
  enum NextStep { case addDate, change, approve }

  var nextStep: NextStep {
    if needsDate { return .addDate }
    return problem == nil ? .approve : .change
  }

  var reviewNote: String? {
    needsDate ? "Add a date before you approve this figure." : problem
  }

  /// One word with an underscore or a digit names a thing for a machine: "mail_october_02". The offer holds no sender,
  /// subject or address for it, so the card says that it is a reference and never makes a link of it.
  var hasSourceReference: Bool {
    !source.contains(where: \.isWhitespace) && source.contains { $0 == "_" || $0.isNumber }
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
  @State private var editing: Editing?
  @State private var isRejecting = false

  private enum Editing { case all, date }

  private var title: LocalizedStringKey {
    if editing != nil { return "Change this draft" }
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
      if let editing {
        MetricEditor(
          fields: draft.fields, startsAtDate: editing == .date, cancel: { self.editing = nil },
          decide: decide)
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
          if let note = draft.fields.reviewNote {
            Text(verbatim: note).font(Letters.second).foregroundStyle(Tint.text2)
          }
          Acts {
            WordButton("Reject", id: "figure.reject") { isRejecting = true }
          } words: {
            if draft.fields.nextStep != .change {
              WordButton("Change", id: "figure.change") { editing = .all }
            }
          } main: {
            mainAct
          }
        }
      }
    }
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain).accessibilityIdentifier("figure.\(draft.id)")
  }

  @ViewBuilder private var mainAct: some View {
    switch draft.fields.nextStep {
    case .addDate:
      Pill("Add date", id: "figure.add_date") { editing = .date }
        .accessibilityHint("Opens this draft at its date.")
    case .change:
      Pill("Change", id: "figure.change") { editing = draft.fields.hasValidDate ? .all : .date }
    case .approve:
      Pill("Approve", id: "figure.approve") { decide(.approve) }
        .accessibilityHint("Lets your bots quote this figure.")
    }
  }

  private var facts: some View {
    VStack(alignment: .leading, spacing: 0) {
      fact("Metric", draft.fields.metric)
      fact("Period", draft.fields.period)
      FactRow(Text("Figure")) {
        exact(draft.fields.value).font(Letters.lead).monospacedDigit()
      }
      fact("Unit", draft.fields.unit)
      FactRow(Text("As of")) { date }
      FactRow(Text(draft.fields.hasSourceReference ? "Source reference" : "Source")) {
        let source = draft.fields.reviewSource
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(source.text).exactly().accessibilityLabel(Text(verbatim: source.label))
          if draft.fields.hasSourceReference {
            Text("Only this reference is available here.")
              .font(Letters.small).foregroundStyle(Tint.text2)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      fact("Previously approved", draft.previous ?? "None for this period")
    }
  }

  /// The warning stands where the date belongs. A date that cannot be read is still shown as it came.
  @ViewBuilder private var date: some View {
    if draft.fields.hasValidDate {
      exact(draft.fields.asOf)
    } else {
      HStack(alignment: .firstTextBaseline, spacing: Space.xs) {
        Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
        if draft.fields.needsDate {
          Text("Date missing").fixedSize(horizontal: false, vertical: true)
        } else {
          exact(draft.fields.asOf).accessibilityLabel(
            Text("Date not valid: \(MarkedText.legible(draft.fields.asOf))"))
        }
      }
      .foregroundStyle(Tint.danger)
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
  let startsAtDate: Bool
  let cancel: () -> Void
  let decide: (MetricDraft.Decision) -> Void
  @State private var fields: MetricFields
  @FocusState private var focus: String?

  init(
    fields: MetricFields, startsAtDate: Bool, cancel: @escaping () -> Void,
    decide: @escaping (MetricDraft.Decision) -> Void
  ) {
    original = fields
    self.startsAtDate = startsAtDate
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
    .onAppear { if startsAtDate { focus = "date" } }
  }

  private func field(_ name: LocalizedStringKey, _ text: Binding<String>, id: String) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(name).font(Letters.small).foregroundStyle(Tint.text2).accessibilityHidden(true)
      TextField(name, text: text, axis: .vertical)
        .focused($focus, equals: id)
        .font(Letters.message).autocorrectionDisabled().entryLook()
        .accessibilityLabel(Text(name)).accessibilityIdentifier("figure.edit.\(id)")
    }
  }
}
