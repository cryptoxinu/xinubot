import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The plug-ins of the owner. Each of these is a page, so that the sheet that the owner signs can lie over it.
enum PlugInsSurface: Surface {
  static let id = "plug_ins"
  static let opensAsPage = true
  static func route() -> SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace {
      PlugInsPage(PlugInsModel(workspace, context.stage))
    }
  }
}

struct PlugInsPage: View {
  @State private var model: PlugInsModel

  init(_ model: PlugInsModel) { _model = State(initialValue: model) }

  var body: some View {
    SidePage("\(PlugInWords.title)", id: "plug_ins", isList: true) {
      if let all = model.all {
        if all.isEmpty {
          Hero(
            .app, title: Text("No plug-ins yet"),
            line: Text("A plug-in teaches your bots something new.")
          )
          .padding(.top, Space.xxl)
        } else {
          PlugInRows(model: model) { open(PlugInSurface.route($0)) }
        }
      } else if let problem = model.unread {
        Hero(
          .app, state: .asleep, title: Text("Plug-ins unavailable"), line: Text(verbatim: problem)
        )
        .padding(.top, Space.xxl)
        Pill("Try again", size: .large, id: "plug_ins.retry") { Task { await model.read() } }
          .padding(.top, Space.xl)
      } else {
        ComingRows("Loading your plug-ins")
      }
    } buttons: {
      if model.all != nil {
        Pill("Add a plug-in", size: .large, id: "plug_ins.add") { open(AddPlugInSurface.route()) }
          .disabled(!model.workspace.link.isLive)
      }
    }
    .refreshable { await model.read() }
    .rereads(model.workspace, model.stage) { await model.read() }
    .task(id: model.isLooking) { await model.follow() }
  }

  private func open(_ route: SurfaceRoute) {
    Task { await model.stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

/// Each plug-in with what the bots can do with it, and at the end how it is.
struct PlugInRows: View {
  let model: PlugInsModel
  let open: (String) -> Void

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      group("Waits for you", model.waiting)
      group("Yours", model.others)
    }
  }

  @ViewBuilder private func group(_ title: LocalizedStringKey, _ all: [ExtensionShown]) -> some View
  {
    if !all.isEmpty {
      GroupLabel(title)
      ForEach(all, id: \.id) { one in
        Button {
          open(one.id)
        } label: {
          ListRow(
            Text(MarkedText.attributed(one.name)).exactly(),
            line: Text(MarkedText.attributed(PlugInWords.sentence(one))).exactly(), isWhole: true
          ) {
            VaultFace(service: one.name)
          } end: {
            Text(verbatim: PlugInWords.short(one))
          }
          .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("plug_ins.\(one.id)")
      }
    }
  }
}
