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
      MetricApprovalPage(model: MetricApprovalModel(host: host))
    }
  }
}

private struct MetricApprovalPage: View {
  @State var model: MetricApprovalModel

  var body: some View {
    ScrollViewReader { scroll in
      SidePage("Company figures", id: MetricApprovalSurface.id) {
        LazyVStack(alignment: .leading, spacing: Space.l) {
          Text("Your bots can quote a figure only after you approve it.")
            .font(Letters.second).foregroundStyle(Tint.text2).id("figures.start")
          if let notice = model.notice {
            Banner(Text(verbatim: notice)).accessibilityIdentifier("figures.notice")
          }
          if let problem = model.problem {
            Text(verbatim: problem).font(Letters.message).foregroundStyle(Tint.ink)
            WordButton("Try again", id: "figures.retry") { Task { await model.load() } }
          } else if model.isSaving {
            Text("Saving…").font(Letters.second).foregroundStyle(Tint.text2)
          } else if model.isLoading {
            ComingRows("Checking company figures")
          } else if model.drafts.isEmpty {
            Text("No figures are waiting for approval.").font(Letters.message).foregroundStyle(
              Tint.ink)
          }
          ForEach(model.drafts) { draft in
            MetricApprovalCard(draft: draft) { decision in
              Task { await model.decide(decision, on: draft) }
            }
            .id("\(draft.id).\(draft.rev)")
            .disabled(model.isSaving || model.isLoading || !model.host.link.isLive)
          }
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

struct MetricApprovalCard: View {
  let draft: MetricDraft
  let decide: (MetricDraft.Decision) -> Void
  @State private var isEditing = false
  @State private var isRejecting = false

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(
        Text(isEditing ? "Change this draft" : "Approve this figure?"),
        line: Text(verbatim: Words.space(draft.space))
      )
      .accessibilityAddTraits(.isHeader)
      if isEditing {
        MetricEditor(fields: draft.fields, cancel: { isEditing = false }, decide: decide)
      } else {
        facts
        Hairline()
        if isRejecting {
          Text("Rejecting removes this draft from the tracker.")
            .font(Letters.second).foregroundStyle(Tint.text2)
          ActRow {
            Pill("Keep draft", id: "figure.keep") { isRejecting = false }
            Pill("Reject draft", .pale, id: "figure.remove") { decide(.reject) }
          }
        } else {
          if let problem = draft.fields.problem {
            Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
          }
          ActRow {
            Pill("Approve", id: "figure.approve") { decide(.approve) }
              .disabled(draft.fields.problem != nil)
            Pill("Change", .pale, id: "figure.change") { isEditing = true }
            Pill("Reject", .pale, id: "figure.reject") { isRejecting = true }
          }
        }
      }
    }
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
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
      fact("As of", draft.fields.asOf)
      fact("Source", draft.fields.source)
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
      field("As of (YYYY-MM-DD)", $fields.asOf, id: "date")
      field("Source", $fields.source, id: "source")
      Text(verbatim: fields.problem ?? "Saving leaves this figure as a draft.")
        .font(Letters.second).foregroundStyle(Tint.text2)
      ActRow {
        Pill("Save draft", id: "figure.save") { decide(.change(fields)) }
          .disabled(fields.problem != nil || fields.changes(from: original).isEmpty)
        Pill("Cancel", .pale, id: "figure.cancel", action: cancel)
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
