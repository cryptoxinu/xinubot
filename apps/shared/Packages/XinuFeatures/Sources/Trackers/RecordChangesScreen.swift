import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// What was changed in the rows behind a card. It is read only, and Undo is its one act.
enum RecordChangesSurface: Surface {
  static let id = "record_changes"

  static func open(_ rows: [(id: RecordId, name: String)]) -> ActionEffect {
    .open(surface: id, RecordWords.parameters(rows))
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    RecordChangesScreen(rows: RecordWords.rows(parameters), stage: context.stage)
  }
}

/// One row shows its changes at once. Of several the owner chooses one first.
struct RecordChangesScreen: View {
  let rows: [RecordRow]
  let stage: Stage
  @State private var path: [RecordRow] = []
  /// The names came along when this was opened. After the next removal they may repeat what is gone.
  @State private var opened: Int

  init(rows: [RecordRow], stage: Stage) {
    self.rows = rows
    self.stage = stage
    _opened = State(initialValue: stage.host.purges)
  }

  var body: some View {
    NavigationStack(path: $path) {
      Group {
        if rows.count == 1, let row = rows.first { changes(of: row, back: nil) } else { list }
      }
      .withoutBars()
      .navigationDestination(for: RecordRow.self) { row in
        changes(of: row) { path = [] }.withoutBars()
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("record_changes")
  }

  private func changes(of row: RecordRow, back: (() -> Void)?) -> some View {
    RecordChanges(
      model: RecordChangesModel(record: row.id, stage: stage), name: row.name, opened: opened,
      back: back, close: { stage.surface = nil })
  }

  private func name(of row: RecordRow) -> String {
    stage.host.isClean(opened) ? row.name : RecordWords.row
  }

  private var list: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        Text(RecordWords.title).titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
          .padding(.horizontal, Space.page).padding(.vertical, Space.l)
        ForEach(rows) { row in
          Button {
            path = [row]
          } label: {
            ListRow(Text(MarkedText.attributed(name(of: row)))) {
              EmptyView()
            } end: {
              Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
            }
          }
          .buttonStyle(RowStyle())
          .accessibilityIdentifier("record.\(row.id)")
        }
      }
      .padding(.bottom, Space.xl)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        RoundButton("Close", "xmark", id: "record_changes.done") { stage.surface = nil }
      }
      .padding(.top, Space.l).padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
  }
}

private struct RecordChanges: View {
  @State var model: RecordChangesModel
  let name: String
  /// The count of removals that the name is from.
  let opened: Int
  let back: (() -> Void)?
  let close: () -> Void

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(MarkedText.attributed(title)).titleLetters().foregroundStyle(Tint.ink)
            .accessibilityAddTraits(.isHeader)
          Text(RecordWords.title).font(Letters.second).foregroundStyle(Tint.text2)
          if model.stayed > 0 {
            NoteLine(symbol: "info.circle", text: Text(verbatim: RecordWords.stayed(model.stayed)))
              .accessibilityIdentifier("record.stayed")
          }
        }
        .padding(.vertical, Space.l)
        changes
      }
      .padding(.horizontal, Space.page).padding(.bottom, Space.xl)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if let back {
          RoundButton("Back", "chevron.left", id: "record.back", action: back)
        }
      } trailing: {
        RoundButton("Close", "xmark", id: "record_changes.close", action: close)
      }
      .padding(.top, Space.l).padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
    .task(id: model.purges) { await model.read() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("record.changes")
  }

  @ViewBuilder private var changes: some View {
    if let history = model.history {
      ForEach(Array(history.revisions.enumerated()), id: \.element.rev) { index, revision in
        if index > 0 { Hairline() }
        RevisionView(
          revision: revision, undo: undo(revision, in: history), open: { model.open($0) })
      }
      if history.revisions.isEmpty {
        Text(RecordWords.nothing).font(Letters.second).foregroundStyle(Tint.text2)
      }
      if history.next != nil {
        QuietAction(to: Text("Older changes"), id: "record.more") {
          Task { await model.readMore() }
        }
        .padding(.vertical, Space.m)
      }
    } else if let problem = model.problem {
      Text(problem).font(Letters.message).foregroundStyle(Tint.text2)
    } else {
      ProgressView().frame(maxWidth: .infinity)
    }
  }

  private var title: String {
    let own = model.isClean(opened) ? name : RecordWords.row
    let known = model.history?.title ?? own
    return known.isEmpty ? own : known
  }

  /// Nil for all but the change that can be taken back now. True: with the other rows of the same change.
  private func undo(_ revision: RecordRevision, in history: RecordHistoryAnswer) -> (
    (Bool) -> Void
  )? {
    guard let rev = history.undoRequestRevision(for: revision) else { return nil }
    return { all in Task { await model.undo(rev, all: all) } }
  }
}

extension RecordHistoryAnswer {
  /// The button belongs to the change being undone. The request must match the row as displayed.
  func undoRequestRevision(for revision: RecordRevision) -> Int? {
    canUndo == revision.rev ? rev : nil
  }
}

/// One change: who and when, each field with its value before and after, and where the value was from.
private struct RevisionView: View {
  let revision: RecordRevision
  /// Nil for all but the change that can be taken back now. True: with the other rows of the same change.
  let undo: ((Bool) -> Void)?
  let open: (ThreadId) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed("\(revision.by) \(RecordWords.what(revision))")).exactly()
          .font(Letters.message.medium).foregroundStyle(Tint.ink)
        HStack(spacing: Space.s) {
          Text(Words.moment(Date(millis: revision.at), now: .now))
          if revision.undone { Text("Undone") }
        }
        .font(Letters.small).foregroundStyle(Tint.text2)
      }
      .accessibilityElement(children: .combine)
      if revision.gone == true {
        Text(RecordWords.gone).font(Letters.second).foregroundStyle(Tint.text2)
      }
      ForEach(revision.changes, id: \.field) { change in
        ChangeRow(change: change, hasBefore: revision.change != .added && !change.isConfirmed)
      }
      ForEach(Array(revision.evidence.enumerated()), id: \.offset) { _, evidence in
        source(evidence)
      }
      if let undo {
        QuietAction(.undo, id: "record.undo") { undo(false) }
        if let rows = revision.together {
          QuietAction(to: Text("Undo all \(rows) rows"), id: "record.undo_all") { undo(true) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, Space.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("revision.\(revision.rev)")
  }

  @ViewBuilder private func source(_ evidence: RecordEvidence) -> some View {
    if let thread = evidence.threadId {
      QuietAction(to: Text(MarkedText.attributed(evidence.says)).exactly(), id: "record.source") {
        open(thread)
      }
    } else {
      NoteLine(symbol: "doc.text", text: Text(MarkedText.attributed(evidence.says)).exactly())
    }
  }
}

private struct ChangeRow: View {
  let change: RecordChange
  let hasBefore: Bool

  var body: some View {
    FactRow(Text(MarkedText.attributed(RecordWords.field(change.field)))) {
      VStack(alignment: .leading, spacing: Space.hair) {
        if hasBefore {
          Text(MarkedText.attributed(RecordWords.value(change.was))).exactly()
            .strikethrough().foregroundStyle(Tint.text2)
            .accessibilityLabel("Before: \(RecordWords.value(change.was))")
        }
        Text(MarkedText.attributed(RecordWords.value(change.now))).exactly()
          .accessibilityLabel(
            hasBefore ? "After: \(RecordWords.value(change.now))" : RecordWords.value(change.now))
      }
      .fixedSize(horizontal: false, vertical: true)
    }
  }
}
