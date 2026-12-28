import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One plug-in: what it brings, thing by thing, and what is on.
enum PlugInSurface: Surface {
  static let id = "plug_in"
  static let opensAsPage = true
  static func route(_ plugIn: String) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["plug_in": plugIn])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace, let plugIn = parameters["plug_in"] {
      PlugInPage(plugIn, PlugInsModel(workspace, context.stage))
    }
  }
}

struct PlugInPage: View {
  private let id: String
  @State private var model: PlugInsModel
  @State private var removes = false
  @Environment(\.dismiss) private var dismiss
  /// There when this is a page in the window of the Mac.
  @Environment(Desk.self) private var desk: Desk?

  init(_ id: String, _ model: PlugInsModel) {
    self.id = id
    _model = State(initialValue: model)
  }

  var body: some View {
    let one = model.plugIn(id)
    SidePage("Plug-in", id: "plug_in") {
      if let one {
        content(one)
      } else if let problem = model.unread {
        Hero(.app, state: .asleep, title: Text(verbatim: problem)).padding(.top, Space.xxl)
      } else if model.all == nil {
        ComingRows("Loading this plug-in")
      } else {
        Hero(.app, title: Text("It is not here any more")).padding(.top, Space.xxl)
      }
    } buttons: {
      if let one {
        if let problem = model.problem {
          FootLine(Text(address: problem), isDanger: true, id: "plug_in.problem") {}
        }
        asks(one)
      }
    }
    .rereads(model.workspace, model.stage) { await model.read() }
    .task(id: model.isLooking) { await model.follow() }
    .confirmationDialog("Remove this plug-in?", isPresented: $removes, titleVisibility: .visible) {
      Button("Remove it", role: .destructive) { Task { await leave { await model.remove(id) } } }
    } message: {
      Text("Its files and all that you turned on of it go. No bot can use it any more.")
    }
  }

  /// A new one that nobody wants is gone with the no, as one that is removed.
  private func leave(_ work: () async -> Void) async {
    await work()
    guard model.problem == nil, model.all != nil, model.plugIn(id) == nil else { return }
    if let desk { desk.back() } else { dismiss() }
  }

  // MARK: What waits

  @ViewBuilder private func asks(_ one: ExtensionShown) -> some View {
    if let proposal = one.proposalId {
      Pill(size: .large, id: "plug_in.sign") {
        Task { await model.sign(proposal) }
      } words: {
        Text(yes(one))
      }
      .disabled(!model.canAct || !model.workspace.canApprove)
      WordButton("No, thanks", id: "plug_in.decline") {
        Task { await leave { await model.decline(proposal) } }
      }
      .disabled(!model.canAct)
    } else if let off = one.off {
      again(one, off)
    }
  }

  private func yes(_ one: ExtensionShown) -> LocalizedStringKey {
    if let update = one.update {
      return update.way == .back ? "Look and go back" : "Look and update"
    }
    return "Look and install"
  }

  @ViewBuilder private func again(_ one: ExtensionShown, _ off: ExtensionOff) -> some View {
    switch off.found {
    case .offered, .looking: EmptyView()
    case .unreachable where PlugInWords.isArchive(one.source), .notKnown:
      Pill("Choose it again", size: .large, id: "plug_in.choose") { open(AddPlugInSurface.route()) }
        .disabled(!model.canAct)
    default:
      if let source = try? one.source?.json() {
        let title: LocalizedStringKey =
          off.found == .importAgain ? "Import again" : "Look there again"
        Pill(title, size: .large, id: "plug_in.again") {
          Task { await model.bring(source) }
        }
        .disabled(!model.canAct)
      }
    }
  }

  // MARK: What it is

  private func content(_ one: ExtensionShown) -> some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      VStack(spacing: Space.card) {
        Tile("puzzlepiece.extension")
        HeroWords(
          title: Text(MarkedText.attributed(one.name)).exactly(),
          line: Text(MarkedText.attributed(one.description ?? "It says nothing about itself."))
            .exactly())
        Text(verbatim: PlugInWords.line(one)).font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("plug_in.state")
      }
      .frame(maxWidth: .infinity).padding(.horizontal, Space.xl)
      if let off = one.off {
        note(PlugInWords.off(off, one.source), id: "plug_in.off")
      } else if one.state == .offered {
        note(PlugInWords.promise, id: "plug_in.promise")
      }
      if let update = one.update { PlugInUpdateView(update: update, now: one) }
      PlugInParts(one: one, model: model) { open(SurfaceRoute(surface: ConnectionsSurface.id)) }
      about(one)
      last(one)
    }
  }

  private func note(_ words: String, id: String) -> some View {
    Text(verbatim: words).font(Letters.message).foregroundStyle(Tint.ink)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
      .accessibilityIdentifier(id)
  }

  private func about(_ one: ExtensionShown) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("About it")
      Facts {
        SignedFact("Came from", PlugInWords.from(one.source, one.git))
        if let version = one.version { SignedFact("Version", version) }
        if let author = one.author { SignedFact("Says it is by", author) }
      }
      .padding(.horizontal, Space.page)
      TechnicalDetails(id: "plug_in.technical") {
        Facts {
          SignedFact("Its name here", one.id)
          SignedFact("Its digest", one.digest)
          if let files = one.files { SignedFact("Files", "\(files)") }
          if let git = one.git { SignedFact("Commit", git.commit) }
          if let subdir = one.git?.subdir { SignedFact("Folder in it", subdir) }
          if let license = one.license { SignedFact("License", license) }
          if let homepage = one.homepage { SignedFact("Its page", homepage) }
        }
      }
      .padding(.horizontal, Space.page)
    }
  }

  private func last(_ one: ExtensionShown) -> some View {
    ActRow {
      if one.previousDigest != nil, one.proposalId == nil {
        WordButton("Back to the version before", id: "plug_in.back") {
          Task {
            await model.bring(.object(["kind": .string("previous"), "id": .string(one.id)]))
          }
        }
      }
      WordButton("Remove", .danger, id: "plug_in.remove") { removes = true }
    }
    .disabled(!model.canAct)
    .padding(.horizontal, Space.page).padding(.top, Space.xl)
  }

  private func open(_ route: SurfaceRoute) {
    Task { await model.stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

extension ExtensionSource {
  /// The same words once more, for another import of it.
  func json() throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(self))
  }
}
