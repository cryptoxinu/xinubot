import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The way to a new plug-in: its link, a file, or a bot that finds it. It ends on the page of the plug-in, which still
/// waits.
enum AddPlugInSurface: Surface {
  static let id = "plug_in_add"
  static let opensAsPage = true
  static func route() -> SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace {
      AddPlugInPage(AddPlugInModel(workspace), context.stage)
    }
  }
}

struct AddPlugInPage: View {
  @State private var model: AddPlugInModel
  @State private var picks = false
  private let stage: Stage

  init(_ model: AddPlugInModel, _ stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  var body: some View {
    SidePage("Add a plug-in", id: "plug_in_add") {
      AddPlugInView(model: model).padding(.top, Space.l)
    } buttons: {
      AddPlugInButtons(
        model: model, pick: { picks = true }, ask: { Task { await ask() } }, open: open)
    }
    .fileImporter(isPresented: $picks, allowedContentTypes: [.folder, .zip]) { picked in
      guard case .success(let url) = picked else { return }
      Task { await model.take(url) }
    }
    .onDisappear { model.leave() }
  }

  private func ask() async {
    guard let wish = await model.ask() else { return }
    stage.surface = nil
    stage.wish = wish
    stage.talk = wish.thread
  }

  private func open(_ plugIn: String) {
    let route = PlugInSurface.route(plugIn)
    Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

struct AddPlugInView: View {
  @Bindable var model: AddPlugInModel

  var body: some View {
    switch model.step {
    case .choosing: choosing
    case .sending:
      Hero(.app, state: .working, title: Text("Sending it to your Mac"))
        .accessibilityIdentifier("plug_in_add.sending")
    case .reading:
      Hero(
        .app, state: .working, title: Text("Looking through it"),
        line: Text(verbatim: PlugInWords.promise)
      )
      .accessibilityIdentifier("plug_in_add.reading")
    case .list(let list): entries(list)
    case .which(let meanings): which(meanings)
    case .failed(let problem):
      Hero(.app, state: .asleep, title: Text("It was not added"), line: Text(address: problem))
        .accessibilityIdentifier("plug_in_add.failed")
    case .done:
      Hero(
        .app, state: .done, title: Text("Found it"),
        line: Text("Nothing is installed yet. See what it can do, then you decide.")
      )
      .accessibilityIdentifier("plug_in_add.done")
    }
  }

  private var choosing: some View {
    VStack(spacing: Space.xl) {
      Hero(.app, title: Text("Paste its link"), line: Text("Or let a bot find one for you."))
      VStack(alignment: .leading, spacing: Space.ten) {
        TextField(
          "Link of the plug-in", text: $model.link,
          prompt: Text(verbatim: "github.com/name/plug-in").foregroundStyle(Tint.text2)
        )
        .plainEntry().entryLook().accessibilityIdentifier("plug_in_add.link")
        if !model.link.isEmpty {
          TechnicalDetails(id: "plug_in_add.technical") {
            TextField(
              "Version", text: $model.version,
              prompt: Text("The newest version").foregroundStyle(Tint.text2)
            )
            .plainEntry().entryLook().accessibilityIdentifier("plug_in_add.version")
          }
        }
      }
      .padding(.horizontal, Space.page)
    }
  }

  private func entries(_ list: PlugInCatalogue) -> some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      HeroWords(
        title: Text(MarkedText.attributed(list.name)).exactly(),
        line: Text("There are several here. Choose one to look at.")
      )
      .frame(maxWidth: .infinity).padding(.horizontal, Space.xl).padding(.bottom, Space.l)
      ForEach(Array(list.entries.enumerated()), id: \.offset) { _, entry in
        Button {
          Task { await model.take(entry: entry) }
        } label: {
          ListRow(
            Text(MarkedText.attributed(entry.name)).exactly(),
            line: Text(
              MarkedText.attributed(entry.isImportable ? entry.description : entry.text)
            ).exactly(), isWhole: true
          ) {
            VaultFace(service: entry.name)
          }
          .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle()).disabled(!entry.isImportable)
        .accessibilityIdentifier("plug_in_add.entry.\(entry.name)")
      }
    }
  }

  /// Both are there, and the link fits both.
  private func which(_ meanings: [PlugInMeaning]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HeroWords(
        title: Text("Which one do you mean?"), line: Text("The link fits more than one version.")
      )
      .frame(maxWidth: .infinity).padding(.horizontal, Space.xl).padding(.bottom, Space.l)
      ForEach(meanings, id: \.version) { meaning in
        Button {
          Task { await model.take(meaning) }
        } label: {
          ListRow(
            Text(MarkedText.attributed(meaning.version)).exactly(),
            line: meaning.subdir.map {
              Text(MarkedText.attributed("Its folder \($0)")).exactly()
            }, isWhole: true
          ) {
            VaultFace(service: meaning.version)
          }
          .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle())
        .accessibilityIdentifier("plug_in_add.meaning.\(meaning.version)")
      }
    }
  }
}

struct AddPlugInButtons: View {
  let model: AddPlugInModel
  let pick: () -> Void
  let ask: () -> Void
  let open: (String) -> Void

  var body: some View {
    switch model.step {
    case .choosing:
      if let problem = model.problem {
        FootLine(Text(address: problem), isDanger: true, id: "plug_in_add.problem") {}
      }
      Pill("Look at it", size: .large, id: "plug_in_add.fetch") { Task { await model.fetch() } }
        .disabled(model.wish == nil || !canAct)
      ActRow {
        WordButton("Ask a bot", .ink, id: "plug_in_add.ask") { ask() }
        WordButton("Choose a file", id: "plug_in_add.pick") { pick() }
      }
      .disabled(!canAct)
    case .sending, .reading:
      Pill("Stop", .danger, size: .large, id: "plug_in_add.stop") { model.stop() }
    case .list, .which, .failed:
      Pill("Choose something else", .pale, size: .large, id: "plug_in_add.back") { model.back() }
    case .done(let plugIn):
      Pill("Look at it", size: .large, id: "plug_in_add.look") { open(plugIn) }
    }
  }

  private var canAct: Bool { model.workspace.link.isLive && !model.isAsking }
}
