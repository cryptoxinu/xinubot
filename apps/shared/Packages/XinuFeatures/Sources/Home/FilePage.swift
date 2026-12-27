import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One text of the owner, as it stands on the Mac: read, change, and see what it was before.
struct FilePage: View {
  let path: String
  let workspace: Workspace
  let roster: RosterModel
  let go: (Place) -> Void
  @State private var model: HomeFileModel
  private let stage: Stage

  init(
    _ path: String, workspace: Workspace, stage: Stage, roster: RosterModel,
    go: @escaping (Place) -> Void
  ) {
    self.path = path
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(initialValue: HomeFileModel(path, workspace: workspace, stage: stage))
  }

  var body: some View {
    let note = LibraryNote(path)
    SidePage("\(note == nil ? HomeWords.title(path) : "Note")", id: "file") {
      VStack(alignment: .leading, spacing: Space.l) {
        if let note {
          VStack(alignment: .leading, spacing: Space.xs) {
            Text(verbatim: note.filename).font(Letters.heading).foregroundStyle(Tint.ink)
              .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: "\(note.scope.kind) · \(note.scope.name(in: roster))")
              .font(Letters.second).foregroundStyle(Tint.text2)
          }
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: note.spokenName(in: roster)))
          .accessibilityAddTraits(.isHeader).accessibilityIdentifier("file.note")
        } else if let use = HomeWords.use(path) {
          Text(verbatim: use).font(Letters.second).foregroundStyle(Tint.text2)
        }
        FileRead(model: model, workspace: workspace) {
          FileText(model: model, prompt: "Nothing yet", noteName: note?.spokenName(in: roster))
          HistoryLink(path: path, go: go)
        }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      FileSave(model: model, workspace: workspace)
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await model.read() }
  }
}

/// What a page shows once the file is there, and before.
struct FileRead<Content: View>: View {
  let model: HomeFileModel
  let workspace: Workspace
  @ViewBuilder let content: Content

  var body: some View {
    if model.file != nil {
      if let conflict = model.conflict { ConflictView(conflict: conflict, model: model) }
      content
    } else if let problem = model.problem
      ?? (workspace.link.isOutOfReach
        ? "Your Mac cannot be reached, and this text is only there." : nil)
    {
      Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("file.problem")
    } else {
      ProgressView().frame(maxWidth: .infinity).padding(.top, Space.xxl)
    }
  }
}

/// The text itself, with how much of it there may be.
struct FileText: View {
  let model: HomeFileModel
  let prompt: LocalizedStringKey
  var noteName: String? = nil

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TextField(
        prompt,
        text: Binding {
          model.body
        } set: {
          model.body = $0
        }, axis: .vertical
      )
      .font(Letters.message).lineLimit(Self.lines...).entryLook()
      .accessibilityLabel(noteName.map { Text(verbatim: $0) } ?? Text("The text"))
      .accessibilityIdentifier("file.text")
      FootLine(
        Text(
          verbatim: HomeWords.count(model.count, of: model.file?.cap)
            + (model.isTooLong ? ". Shorten it to save it." : "")),
        isDanger: model.isTooLong, id: "file.count"
      ) {
        EmptyView()
      }
    }
  }

  private static let lines = 6
}

/// Both texts, when somebody else was faster. The owner's own stays in the field below.
private struct ConflictView: View {
  let conflict: HomeFileModel.Conflict
  let model: HomeFileModel

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      NoteLine(
        symbol: "arrow.triangle.branch",
        text: Text(
          conflict.theirs == nil
            ? "It was removed while you wrote. Nothing was saved yet."
            : "It changed while you wrote. Nothing was saved yet."))
      if let theirs = conflict.theirs {
        Text("What it says now").font(Letters.second.semibold).foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        Text(MarkedText.attributed(theirs.trimmingCharacters(in: .newlines))).exactly()
          .font(Letters.message).foregroundStyle(Tint.ink)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(Space.card).ground(.field)
          .accessibilityIdentifier("file.theirs")
      }
      Acts {
        WordButton(conflict.theirs == nil ? "Leave it removed" : "Take this one", id: "file.take") {
          Task { await model.takeTheirs() }
        }
      } main: {
        Pill("Save mine", id: "file.mine") { Task { await model.keepMine() } }
          .disabled(model.isBusy || model.isTooLong)
      }
    }
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("file.conflict")
  }
}

/// The button at the foot, and beside it why it does not work now.
struct FileSave: View {
  let model: HomeFileModel
  let workspace: Workspace
  var save: LocalizedStringKey = "Save"

  var body: some View {
    if model.file != nil, model.conflict == nil {
      if model.isChanged {
        if workspace.link.isOutOfReach {
          Text(verbatim: HomeWords.offline).font(Letters.small).foregroundStyle(Tint.text2)
            .multilineTextAlignment(.center).accessibilityIdentifier("file.offline")
        }
        Pill(save, size: .large, id: "file.save") { Task { await model.save() } }
          .disabled(model.isBusy || model.isTooLong || !workspace.link.isLive)
      } else if model.isSaved {
        FootLine(Text("Saved"), id: "file.saved") { EmptyView() }
      }
    }
  }
}

struct HistoryLink: View {
  let path: String
  let go: (Place) -> Void

  var body: some View {
    QuietAction(to: Text("What changed, and when"), id: "file.history") { go(.history(path)) }
  }
}
