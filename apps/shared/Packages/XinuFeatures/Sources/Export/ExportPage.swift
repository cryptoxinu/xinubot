import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuSync

/// "Export": all of one space in one sealed file. There is nothing to choose but the space (part 5 of L34).
struct ExportPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  @State private var model: ExportModel
  @State private var saves = false
  @State private var ends = false

  init(workspace: Workspace, roster: RosterModel, stage: Stage) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    _model = State(
      initialValue: ExportModel(
        workspace: workspace, stage: stage, space: roster.spaces(of: nil)[0]))
  }

  var body: some View {
    SidePage("Export", id: "export") {
      ExportSteps(model: model, spaces: roster.spaces(of: nil))
        .frame(maxWidth: Size.column).frame(maxWidth: .infinity)
        .padding(.top, Space.l)
    } buttons: {
      if let problem = model.problem {
        FootLine(Text(verbatim: problem), isDanger: true, id: "export.problem") {}
      }
      buttons
    }
    .rereads(workspace, stage, on: workspace.news.exports) { await model.read() }
    .task(id: Question(space: model.space, isLive: workspace.link.isLive, asks: asks)) {
      if asks, workspace.link.isLive { await model.lookAt() }
    }
    .fileMover(isPresented: $saves, file: model.file?.url) { result in
      switch result {
      case .success(let url): Task { await model.moved(to: url) }
      case .failure(let error): model.notMoved(error)
      }
    }
    .confirmationDialog("Delete this export?", isPresented: $ends, titleVisibility: .visible) {
      Button("Delete it", role: .destructive) { Task { await model.end() } }
    } message: {
      Text("Your Mac deletes the file that it made. What is in the space stays as it is.")
    }
  }

  private struct Question: Equatable {
    let space: Slug
    let isLive: Bool
    let asks: Bool
  }

  /// It is read again after the sheet for the signature: the recovery key may be another one by then.
  private var asks: Bool {
    stage.signing == nil && model.all != nil && (model.step == .choosing || model.step == .key)
  }

  @ViewBuilder private var buttons: some View {
    switch model.step {
    case .choosing:
      Pill("Make its key", size: .large, id: "export.make_key") { model.makeKey() }
        .disabled(model.look == nil || model.look?.short != nil)
    case .key:
      Pill(size: .large, id: "export.sign") {
        Task { await model.sign() }
      } words: {
        Text("Export \(Words.space(model.space))")
      }
      .disabled(model.look == nil || model.isBusy || !workspace.link.isLive)
      WordButton("Not now", id: "export.back") { model.forgetKey() }
    case .making:
      WordButton("Stop it", .danger, id: "export.end") { ends = true }.disabled(model.isBusy)
    case .ready:
      Pill(model.isBusy ? "One moment" : "Save the file", size: .large, id: "export.save") {
        Task {
          await model.fetch()
          saves = model.file != nil
        }
      }
      .disabled(model.isBusy || !workspace.link.isLive)
      WordButton("Delete it", .danger, id: "export.end") { ends = true }.disabled(model.isBusy)
    case .over(let state):
      Pill(
        state.state == .saved ? "Export another space" : "Start again", .pale, size: .large,
        id: "export.again"
      ) { model.startAgain() }
    }
  }
}

/// What stands on the page, by how far it is.
struct ExportSteps: View {
  let model: ExportModel
  let spaces: [Slug]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xl) {
      switch model.step {
      case .choosing: question
      case .key:
        Text("This key opens the export").titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
      case .making(let state):
        head(state, .working)
        ProgressBar(Double(state.done ?? 0) / 100).padding(.horizontal, Space.xl)
      case .ready(let state): head(state, .waiting)
      case .over(let state): head(state, state.state == .saved ? .done : .asleep)
      }
      if let key = model.key { ExportKeyCard(key: key, opensWithPaper: opensWithPaper) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page)
  }

  private var opensWithPaper: Bool { model.look?.recovery != nil }

  private func head(_ state: ExportState, _ look: AvatarState) -> some View {
    Hero(
      .app, state: look, title: Text(verbatim: ExportWords.title(state)),
      line: Text(verbatim: ExportWords.line(state))
    )
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("export.state.\(state.state.rawValue)")
  }

  @ViewBuilder private var question: some View {
    Sentence {
      Text("Take along everything of")
      InlinePill(Words.space(model.space), id: "export.space") {
        ForEach(spaces, id: \.self) { space in
          Button(Words.space(space)) { model.space = space }
        }
      }
    }
    .font(Letters.lead).foregroundStyle(Tint.ink)
    if let look = model.look {
      VStack(alignment: .leading, spacing: Space.m) {
        Text(verbatim: ExportWords.inIt(look)).font(Letters.message).foregroundStyle(Tint.ink)
          .accessibilityIdentifier("export.in")
        if let out = ExportWords.notInIt(look.leftOut) {
          Text(verbatim: out).font(Letters.second).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("export.out")
        }
        if let short = look.short {
          Text(verbatim: ExportWords.noRoomThere(short)).font(Letters.second.medium)
            .foregroundStyle(Tint.danger).accessibilityIdentifier("export.short")
        }
      }
      .fixedSize(horizontal: false, vertical: true)
    } else if model.problem == nil {
      Text("Looking at what is in it").font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("export.looking")
    }
  }
}

/// The key, whole and in its groups. It is on this page and nowhere else, so what to do with it stands below.
struct ExportKeyCard: View {
  let key: ExportKey
  let opensWithPaper: Bool
  @State private var isCopied = false

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text(verbatim: key.groups.joined(separator: " ")).font(Letters.address)
        .foregroundStyle(Tint.ink).lineSpacing(Space.xs)
        .speechSpellsOutCharacters().privacySensitive()
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("export.key")
      Text(verbatim: opensWithPaper ? ExportWords.ownKeyToo : ExportWords.onlyKey)
        .font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("export.key.note")
      WordButton(isCopied ? "Copied" : "Copy", .ink, id: "export.copy") {
        Compat.copySecret(key.text)
        isCopied = true
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("export.key.card")
  }
}
