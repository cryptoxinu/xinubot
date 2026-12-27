import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// One row, every field of it. A tap on a value asks for the new one in its place.
struct TrackerRowPage: View {
  let model: TrackerModel
  let record: RecordId
  let stage: Stage
  @State private var asked: TrackerAsked?

  init(model: TrackerModel, record: RecordId, stage: Stage, asked: TrackerAsked? = nil) {
    self.model = model
    self.record = record
    self.stage = stage
    _asked = State(initialValue: asked)
  }

  /// What was deleted for good may stand in the question too.
  private var question: Binding<TrackerAsked>? {
    guard let open = asked, open.purges == model.host.purges else { return nil }
    return Binding {
      asked ?? open
    } set: {
      if asked != nil { asked = $0 }
    }
  }

  var body: some View {
    SidePage("\(Words.space(model.slug))", id: TrackerRowSurface.id, isList: true) {
      VStack(alignment: .leading, spacing: Space.l) {
        if let copy = model.copy, let row = copy.row(record) {
          TrackerStanding(model: model)
          head(row, copy)
          let conflicts = model.conflicts(of: record)
          // One black button at a time: that of the newest question.
          ForEach(conflicts) { conflict in
            TrackerConflictView(
              conflict: conflict, model: model,
              isMain: question == nil && conflict.id == conflicts.last?.id
            ) { finish($0, conflict.id) }
          }
          if let question {
            TrackerQuestion(asked: question, model: model, copy: copy) {
              model.clearRefusals(of: record)
              asked = nil
            } done: {
              finish($0, $1)
            }
            .id(question.wrappedValue.spot)
          } else {
            let waiting = model.proposals(for: record)
            ForEach(waiting, id: \.id) { proposal in
              TrackerWaiting(
                proposal: proposal, record: record, model: model,
                isMain: conflicts.isEmpty && proposal.id == waiting.first?.id, go: go)
            }
            facts(row, copy, Set(conflicts.map(\.field.name)))
          }
        } else if model.copy != nil || model.isGone {
          Text(
            verbatim: model.refusal(of: record)
              ?? String(localized: "This row is not there any more.")
          )
          .font(Letters.message).foregroundStyle(Tint.ink)
          .accessibilityIdentifier("tracker.gone")
        } else if !model.host.link.isLive {
          TrackerAway()
        } else if let problem = model.problem {
          TrackerProblem(words: problem) { Task { await model.load() } }
        } else {
          ComingRows("Reading the row")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.top, Space.s)
    }
    .modifier(ReadsTracker(model: model, stage: stage))
    .modifier(ReadsProposals(model: model))
    .onChange(of: model.host.purges) { asked = nil }
    .onDisappear { model.clearRefusals(of: record) }
  }

  /// `spot`: the field that was answered. What the owner is writing in another one stays.
  private func finish(_ saved: TrackerModel.Saved, _ spot: TrackerSpot) {
    if saved == .saved { stage.done = DoneLine(String(localized: "Saved")) }
    guard let open = asked else { return }
    if open.spot != spot {
      asked?.row = model.afterOwnChange(open.row)
    } else if saved != .failed {
      // After a conflict both values take the place of the question.
      asked = nil
    }
  }

  private func head(_ row: TrackerRow, _ copy: TrackerCopy) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed(copy.name(of: row))).titleLetters().foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
      if let note = TrackerWords.note(row.origin) {
        NoteLine(symbol: "exclamationmark.triangle", text: Text(verbatim: note))
          .accessibilityIdentifier("tracker.from_outside")
      }
    }
  }

  /// `asked`: those about which a question stands above. They are answered there.
  @ViewBuilder private func facts(_ row: TrackerRow, _ copy: TrackerCopy, _ asked: Set<String>)
    -> some View
  {
    Facts {
      ForEach(copy.head.fields, id: \.name) { field in
        let value = copy.value(field, of: row)
        if model.isFigures || asked.contains(field.name) || model.whyNot(field) != nil {
          fact(field, value)
        } else {
          Button {
            model.clearRefusals(of: record)
            self.asked = TrackerAsked(field: field, row: row, purges: model.host.purges)
          } label: {
            fact(field, value).contentShape(.rect)
          }
          .buttonStyle(RowStyle()).accessibilityHint("Changes this")
          .accessibilityIdentifier("tracker.field.\(field.name)")
        }
      }
    }
    if asked.isEmpty, let refusal = model.refusal(of: record) {
      Text(verbatim: refusal).font(Letters.second).foregroundStyle(Tint.danger)
        .accessibilityIdentifier("tracker.refusal")
    }
    if model.isFigures { figure(row) } else { reasons(copy) }
    QuietAction(to: Text(RecordWords.title), id: "tracker.changes") {
      go(RecordChangesSurface.open([(row.id, copy.name(of: row))]))
    }
    .disabled(!model.host.link.isLive)
  }

  private func fact(_ field: TrackerField, _ value: String?) -> some View {
    FactRow(Text(verbatim: TrackerWords.field(field.name))) {
      Text(MarkedText.attributed(value ?? TrackerWords.empty)).exactly()
        .foregroundStyle(value == nil ? Tint.text2 : Tint.ink)
        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
    }
  }

  /// Why a value cannot be tapped, each reason once.
  @ViewBuilder private func reasons(_ copy: TrackerCopy) -> some View {
    let all = Set(copy.head.fields.compactMap { model.whyNot($0) }).sorted()
    ForEach(all, id: \.self) { reason in
      Text(verbatim: reason).font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("tracker.why_not")
    }
  }

  @ViewBuilder private func figure(_ row: TrackerRow) -> some View {
    if row.data["status"] == .string("approved") {
      Text(verbatim: TrackerWords.approvedFigure).font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("tracker.approved")
    } else {
      QuietAction(to: Text("Check this figure"), id: "tracker.check_figure") {
        go(.open(surface: MetricApprovalSurface.id, [:]))
      }
    }
  }

  private func go(_ effect: ActionEffect) {
    Task { await stage.perform(effect, card: nil) }
  }
}

/// Both values of a field that somebody else changed first. Neither is lost before the owner has chosen.
struct TrackerConflictView: View {
  let conflict: TrackerConflict
  let model: TrackerModel
  /// It has the one black button of the page.
  let isMain: Bool
  let done: (TrackerModel.Saved) -> Void

  var body: some View {
    let name = conflict.field.name
    let field = TrackerWords.field(name)
    let why = model.whyNot(conflict.field)
    VStack(alignment: .leading, spacing: Space.l) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text("Which one holds?").font(Letters.lead).foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        Text("\(field) was changed while you wrote. Yours is not saved yet.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      Abreast(alignment: .top, spacing: Space.m) {
        side("Yours", conflict.yours, id: "tracker.conflict.yours.\(name)")
        side("There now", conflict.now, id: "tracker.conflict.now.\(name)")
      }
      if let note = TrackerWords.note(conflict.row.origin) {
        NoteLine(symbol: "exclamationmark.triangle", text: Text(verbatim: note))
          .accessibilityIdentifier("tracker.conflict.from_outside.\(name)")
      }
      if !conflict.also.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          Text("Also changed since").font(Letters.second.semibold).foregroundStyle(Tint.ink)
            .accessibilityAddTraits(.isHeader)
          Facts {
            ForEach(conflict.also) { other in
              FactRow(Text(verbatim: TrackerWords.field(other.field.name))) {
                VStack(alignment: .leading, spacing: Space.hair) {
                  words(other.was, other.field).strikethrough().foregroundStyle(Tint.text2)
                    .accessibilityLabel("Before: \(said(other.was, other.field))")
                  words(other.now, other.field)
                    .accessibilityLabel("After: \(said(other.now, other.field))")
                }
                .fixedSize(horizontal: false, vertical: true)
              }
            }
          }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tracker.conflict.also.\(name)")
      }
      if let refusal = model.refusal(conflict.id) {
        Text(verbatim: refusal).font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("tracker.refusal")
      }
      if let why {
        Text(verbatim: why).font(Letters.second).foregroundStyle(Tint.text2)
      }
      Acts(words: {
        WordButton("Keep what is there", .ink, id: "tracker.conflict.keep.\(name)") {
          model.keepTheirs(conflict)
        }
        if !isMain {
          WordButton("Use mine", .ink, id: "tracker.conflict.mine.\(name)", action: takeMine)
            .disabled(why != nil || model.isSaving)
        }
      }) {
        if isMain {
          Pill("Use mine", id: "tracker.conflict.mine.\(name)", action: takeMine)
            .disabled(why != nil || model.isSaving)
        }
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("tracker.conflict.\(name)")
  }

  private func takeMine() { Task { done(await model.takeMine(conflict)) } }

  private func side(_ name: LocalizedStringKey, _ value: JSONValue?, id: String) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(name).font(Letters.small).foregroundStyle(Tint.text2)
      words(value, conflict.field).font(Letters.lead).foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.field)
    .accessibilityElement(children: .combine).accessibilityIdentifier(id)
  }

  private func words(_ value: JSONValue?, _ field: TrackerField) -> Text {
    Text(MarkedText.attributed(said(value, field))).exactly()
  }

  private func said(_ value: JSONValue?, _ field: TrackerField) -> String {
    TrackerWords.value(value, field, people: model.copy?.people ?? [:]) ?? TrackerWords.empty
  }
}
