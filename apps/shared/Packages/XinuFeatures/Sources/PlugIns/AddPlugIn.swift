import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The way to a new plug-in: a file, or the link of a repository. It ends on the page of the plug-in, which still waits.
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
      content.padding(.top, Space.l)
    } buttons: {
      buttons
    }
    .fileImporter(isPresented: $picks, allowedContentTypes: [.folder, .zip]) { picked in
      guard case .success(let url) = picked else { return }
      Task { await model.take(url) }
    }
  }

  @ViewBuilder private var content: some View {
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
    case .failed(let problem):
      Hero(.app, state: .asleep, title: Text("It was not added"), line: Text(address: problem))
        .accessibilityIdentifier("plug_in_add.failed")
    case .done:
      Hero(
        .app, state: .done, title: Text("Read, and not installed yet"),
        line: Text("Look at what it brings. Then you decide.")
      )
      .accessibilityIdentifier("plug_in_add.done")
    }
  }

  private var choosing: some View {
    VStack(spacing: Space.xl) {
      Hero(
        .app, title: Text("Paste a link, or choose a file"),
        line: Text(
          "The link of a repository, or a folder or zip with the plug-in. \(PlugInWords.promise)"))
      VStack(alignment: .leading, spacing: Space.ten) {
        TextField(
          "Link of a repository", text: $model.link,
          prompt: Text(verbatim: "github.com/name/plug-in").foregroundStyle(Tint.text2)
        )
        .plainEntry().entryLook().accessibilityIdentifier("plug_in_add.link")
        if model.needsVersion {
          TextField(
            "Version", text: $model.version,
            prompt: Text("Which version, such as v1.2").foregroundStyle(Tint.text2)
          )
          .plainEntry().entryLook().accessibilityIdentifier("plug_in_add.version")
          Text("Your Mac keeps exactly that one, whatever the name means later.")
            .font(Letters.small).foregroundStyle(Tint.text2)
        }
      }
      .padding(.horizontal, Space.page)
    }
  }

  private func entries(_ list: PlugInCatalogue) -> some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      HeroWords(
        title: Text(MarkedText.attributed(list.name)).exactly(),
        line: Text("A list of plug-ins. Choose one to look at.")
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
            Tile("puzzlepiece.extension")
          } end: {
            if let version = entry.version { Text(MarkedText.attributed(version)).exactly() }
          }
          .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle()).disabled(!entry.isImportable)
        .accessibilityIdentifier("plug_in_add.entry.\(entry.name)")
      }
    }
  }

  @ViewBuilder private var buttons: some View {
    switch model.step {
    case .choosing:
      if !model.link.isEmpty {
        Pill("Look at it", size: .large, id: "plug_in_add.fetch") { Task { await model.fetch() } }
          .disabled(model.wish == nil || !model.workspace.link.isLive)
      }
      Pill(
        "Choose a file", model.link.isEmpty ? .main : .pale, size: .large, id: "plug_in_add.pick"
      ) { picks = true }
      .disabled(!model.workspace.link.isLive)
    case .sending: EmptyView()
    case .reading:
      Pill("Stop", .danger, size: .large, id: "plug_in_add.stop") { Task { await model.stop() } }
    case .list, .failed:
      Pill("Choose something else", .pale, size: .large, id: "plug_in_add.back") { model.back() }
    case .done(let plugIn):
      Pill("Look at it", size: .large, id: "plug_in_add.look") {
        let route = PlugInSurface.route(plugIn)
        Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
      }
    }
  }
}
