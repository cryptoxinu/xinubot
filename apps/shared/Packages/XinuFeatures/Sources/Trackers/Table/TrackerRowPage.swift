import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// One row, every field of it. A tap on a value asks for the new one in its place.
struct TrackerRowPage: View {
  let model: TrackerModel
  let record: RecordId
  let stage: Stage
  @State private var asked: Asked?

  /// The row as it was when the owner began: a change that comes in meanwhile must not slip under their answer.
  struct Asked: Equatable {
    let field: TrackerField
    let row: TrackerRow
  }

  init(model: TrackerModel, record: RecordId, stage: Stage, asked: Asked? = nil) {
    self.model = model
    self.record = record
    self.stage = stage
    _asked = State(initialValue: asked)
  }

  var body: some View {
    SidePage("\(Words.space(model.slug))", id: TrackerRowSurface.id, isList: true) {
      VStack(alignment: .leading, spacing: Space.l) {
        if let copy = model.copy, let row = copy.row(record) {
          TrackerStanding(model: model)
          head(row, copy)
          if let conflict = model.conflict, conflict.row.id == record {
            TrackerConflictView(conflict: conflict, model: model) { finish($0) }
          } else if let asked {
            TrackerQuestion(asked: asked, model: model, copy: copy) {
              model.clearRefusal()
              self.asked = nil
            } done: {
              finish($0)
            }
            .id(asked.field.name)
          } else {
            facts(row, copy)
          }
        } else if model.copy != nil {
          Text(verbatim: model.refusal ?? String(localized: "This row is not there any more."))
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
    // What was deleted for good may stand in the question too.
    .onChange(of: model.host.trackerPurges) { asked = nil }
    .onDisappear { model.clearRefusal() }
  }

  private func finish(_ saved: TrackerModel.Saved) {
    switch saved {
    case .saved:
      asked = nil
      stage.done = DoneLine(String(localized: "Saved"))
    // Both values take the place of the question.
    case .conflict: asked = nil
    case .failed: break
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

  @ViewBuilder private func facts(_ row: TrackerRow, _ copy: TrackerCopy) -> some View {
    Facts {
      ForEach(copy.head.fields, id: \.name) { field in
        let value = copy.value(field, of: row)
        if model.isFigures || model.whyNot(field) != nil {
          fact(field, value)
        } else {
          Button {
            model.clearRefusal()
            asked = Asked(field: field, row: row)
          } label: {
            fact(field, value).contentShape(.rect)
          }
          .buttonStyle(RowStyle()).accessibilityHint("Changes this")
          .accessibilityIdentifier("tracker.field.\(field.name)")
        }
      }
    }
    if let refusal = model.refusal {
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
  let done: (TrackerModel.Saved) -> Void

  var body: some View {
    let field = TrackerWords.field(conflict.field.name)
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
        side("Yours", conflict.yours, id: "tracker.conflict.yours")
        side("There now", conflict.now, id: "tracker.conflict.now")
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
        .accessibilityIdentifier("tracker.conflict.also")
      }
      if let refusal = model.refusal {
        Text(verbatim: refusal).font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("tracker.refusal")
      }
      if let why {
        Text(verbatim: why).font(Letters.second).foregroundStyle(Tint.text2)
      }
      Acts(words: {
        WordButton("Keep what is there", .ink, id: "tracker.conflict.keep") {
          model.keepTheirs()
        }
      }) {
        Pill("Use mine", id: "tracker.conflict.mine") {
          Task { done(await model.takeMine()) }
        }
        .disabled(why != nil || model.isSaving)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("tracker.conflict")
  }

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
