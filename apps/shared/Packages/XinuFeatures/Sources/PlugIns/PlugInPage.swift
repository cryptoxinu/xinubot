import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One plug-in: what your bots can do with it, what it may touch, and the one thing to do next.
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
        PlugInView(one: one, model: model, open: open) { removes = true }
      } else if let problem = model.unread {
        Hero(.app, state: .asleep, title: Text(verbatim: problem)).padding(.top, Space.xxl)
      } else if model.all == nil {
        ComingRows("Loading this plug-in")
      } else {
        Hero(.app, title: Text("It is not here any more")).padding(.top, Space.xxl)
      }
    } buttons: {
      if let one {
        PlugInButtons(one: one, model: model, open: open) { proposal in
          await leave { await model.decline(proposal) }
        }
      }
    }
    .rereads(model.workspace, model.stage) { await model.read() }
    .task(id: model.isLooking) { await model.follow() }
    .onDisappear { model.leave() }
    .confirmationDialog("Remove this plug-in?", isPresented: $removes, titleVisibility: .visible) {
      Button("Remove it", role: .destructive) { remove() }
      if let connections = one?.connections, !connections.isEmpty {
        Button(PlugInWords.removalToo(connections), role: .destructive) { remove(connections) }
      }
    } message: {
      if let one { Text(MarkedText.attributed(PlugInWords.removal(one))) }
    }
  }

  private func remove(_ connections: [ExtensionConnection] = []) {
    Task { await leave { await model.remove(id, disconnecting: connections) } }
  }

  /// A new one that nobody wants is gone with the no, as one that is removed.
  private func leave(_ work: () async -> Void) async {
    await work()
    guard model.problem == nil, model.all != nil, model.plugIn(id) == nil else { return }
    if let desk { desk.back() } else { dismiss() }
  }

  private func open(_ route: SurfaceRoute) {
    Task { await model.stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

/// What stands at the foot: the one thing to do next, and nothing while there is none.
struct PlugInButtons: View {
  let one: ExtensionShown
  let model: PlugInsModel
  let open: (SurfaceRoute) -> Void
  let decline: (ProposalId) async -> Void

  var body: some View {
    if let problem = model.problem {
      FootLine(Text(address: problem), isDanger: true, id: "plug_in.problem") {}
    }
    if let proposal = one.proposalId {
      Pill(size: .large, id: "plug_in.sign") {
        Task { await model.sign(proposal) }
      } words: {
        Text(yes)
      }
      .disabled(!model.canAct || !model.workspace.canApprove)
      WordButton("No, thanks", id: "plug_in.decline") { Task { await decline(proposal) } }
        .disabled(!model.canAct)
    } else if let off = one.off {
      again(off)
    } else if one.state == .installed {
      turnOn
    }
  }

  private var yes: LocalizedStringKey {
    switch one.update?.way {
    case .back?: "Go back to it"
    case .some: "Update it"
    case nil: one.off == nil ? "Install it" : "Install it again"
    }
  }

  /// While all of it is off. Whoever has turned a part of it on has chosen, and is not asked for the rest.
  @ViewBuilder private var turnOn: some View {
    let skills = PlugInWords.skills(one.items)
    if !skills.isEmpty, !skills.contains(where: \.enabled) {
      Pill(size: .large, id: "plug_in.all") {
        Task { await model.turn(skills, on: true) }
      } words: {
        Text(
          skills.count > PlugInsModel.atOnce
            ? "Turn on the first \(PlugInsModel.atOnce)" : "Turn it on")
      }
      .disabled(!model.canAct || !model.workspace.canApprove)
    }
  }

  @ViewBuilder private func again(_ off: ExtensionOff) -> some View {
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
}

/// All of one plug-in above its buttons.
struct PlugInView: View {
  let one: ExtensionShown
  let model: PlugInsModel
  let open: (SurfaceRoute) -> Void
  let remove: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(spacing: Space.card) {
        VaultFace(service: one.name)
        HeroWords(
          title: Text(MarkedText.attributed(one.name)).exactly(),
          line: Text(MarkedText.attributed(PlugInWords.sentence(one))).exactly())
        Text(verbatim: PlugInWords.state(one)).font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("plug_in.state")
        Text(MarkedText.attributed(PlugInWords.cameFrom(one.source, one.git))).exactly()
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("plug_in.from")
      }
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity).padding(.horizontal, Space.xl)
      if let off = one.off { note(PlugInWords.off(off, one.source), id: "plug_in.off") }
      if let update = one.update { PlugInUpdateView(update: update, now: one) }
      PlugInParts(one: one, model: model) { open(SurfaceRoute(surface: ConnectionsSurface.id)) }
      if one.state == .offered { note(PlugInWords.promise, id: "plug_in.promise") }
      last
      TechnicalDetails(id: "plug_in.technical") { PlugInDetails(one: one) }
        .padding(.horizontal, Space.page).padding(.top, Space.l)
    }
  }

  private func note(_ words: String, id: String) -> some View {
    Text(verbatim: words).font(Letters.message).foregroundStyle(Tint.ink)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
      .accessibilityIdentifier(id)
  }

  private var last: some View {
    let on = PlugInWords.skills(one.items).filter(\.enabled)
    return ActRow {
      if one.state == .installed, !on.isEmpty {
        WordButton(id: "plug_in.off_all") {
          Task { await model.turn(on, on: false) }
        } words: {
          Text(
            on.count > PlugInsModel.atOnce
              ? "Turn off the first \(PlugInsModel.atOnce)" : "Turn it off")
        }
        .disabled(!model.workspace.canApprove)
      }
      if one.previousDigest != nil, one.proposalId == nil {
        WordButton("Back to the version before", id: "plug_in.back") {
          Task {
            await model.bring(.object(["kind": .string("previous"), "id": .string(one.id)]))
          }
        }
      }
      if one.state != .offered {
        WordButton("Remove", .danger, id: "plug_in.remove") { remove() }
      }
    }
    .disabled(!model.canAct)
    .padding(.horizontal, Space.page).padding(.top, Space.xl)
  }
}

extension ExtensionSource {
  /// The same words once more, for another import of it.
  func json() throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(self))
  }
}
