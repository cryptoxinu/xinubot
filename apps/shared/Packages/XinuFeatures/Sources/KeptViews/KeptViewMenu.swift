import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

extension EnvironmentValues {
  /// Whether this app has widgets, in which a kept view can stand.
  @Entry public var hasWidgets = false
}

/// Everything that the owner can do with a view: behind the button of its page and its card, and where a finger rests on
/// its tile or its row.
struct KeptViewItems: View {
  let id: ViewId
  let bot: BotFace
  let model: KeptViewsModel
  let stage: Stage
  /// The page of the view closes when the view goes.
  var close: () -> Void = {}
  @Environment(\.openKeptWindow) private var openWindow
  @Environment(\.hasWidgets) private var hasWidgets

  var body: some View {
    Group {
      if let view = model.view(id) {
        if let openWindow {
          Button("Open in New Window", systemImage: "macwindow.badge.plus") {
            openWindow(view.id)
          }
          .accessibilityIdentifier("view.window.open")
          Divider()
        }
        let (pin, home) = (view.places.pin, view.places.home)
        Button(
          pin ? "Unpin from \(bot.name)" : "Pin to \(bot.name)",
          systemImage: pin ? "pin.slash" : "pin"
        ) { place(view, .pin, !pin) }
        Button(home ? "Take off Home" : "Put on Home", systemImage: "square.grid.2x2") {
          place(view, .home, !home)
        }
        if hasWidgets {
          let isOutside = view.places.widget
          Button(
            isOutside ? "Take out of Widgets" : "Show in Widgets", systemImage: "widget.small"
          ) { place(view, .widget, !isOutside) }
        }
        Divider()
        Button("Simpler", systemImage: "rectangle.compress.vertical") {
          Task { await model.makeSimpler(id) }
        }
        Button("Earlier versions", systemImage: "clock.arrow.circlepath") {
          stage.surface = ViewVersionsSurface.route(view, bot: bot)
        }
        Button("Rename", systemImage: "pencil") { model.renaming = view }
        Divider()
        Button("Remove", systemImage: "trash", role: .destructive) {
          Task { if await model.remove(view) { close() } }
        }
      } else {
        Button("Keep", systemImage: "pin") { Task { await model.keep(id, bot: bot.name) } }
      }
    }
    .disabled(model.busy.contains(id))
  }

  private func place(_ view: KeptView, _ spot: KeptViewsModel.Spot, _ on: Bool) {
    Task { await model.place(view, spot, on, bot: bot.name) }
  }
}

/// In the header of a page that a bot made. Nothing stands there where this Mac cannot keep a view.
struct KeptViewButton: View {
  let id: ViewId
  let bot: BotFace
  let stage: Stage
  let close: () -> Void
  @Environment(KeptViewsModel.self) private var model: KeptViewsModel?
  @Environment(\.openKeptWindow) private var openWindow

  var body: some View {
    if let model, model.views != nil {
      Menu {
        KeptViewItems(id: id, bot: bot, model: model, stage: stage, close: close)
      } label: {
        RoundLabel("More", "ellipsis")
      }
      .menuIndicator(.hidden).buttonStyle(.plain).help("More")
      .accessibilityIdentifier("view.menu")
      .focusedSceneValue(\.openCurrentView, openAction)
    }
  }

  private var openAction: (() -> Void)? {
    guard let openWindow, model?.view(id) != nil, model?.busy.contains(id) == false else {
      return nil
    }
    return { openWindow(id) }
  }
}

/// At the foot of the card of a view and of its panel: one word that keeps it, and the menu once it is kept.
struct KeptViewFoot: View {
  let id: ViewId
  let bot: BotFace
  let stage: Stage
  @Environment(KeptViewsModel.self) private var model: KeptViewsModel?

  var body: some View {
    if let model, model.views != nil {
      Group {
        if model.view(id) == nil {
          QuietAction(.keep, id: "view.keep") { Task { await model.keep(id, bot: bot.name) } }
            .disabled(model.busy.contains(id))
        } else {
          WordMenu(id: "view.kept") {
            KeptViewItems(id: id, bot: bot, model: model, stage: stage)
          } words: {
            HStack(spacing: Space.xs) {
              Image(systemName: "pin.fill").font(Letters.wordSymbol).accessibilityHidden(true)
              Text("Kept")
              Image(systemName: "ellipsis").font(Letters.wordSymbol).accessibilityHidden(true)
            }
          }
        }
      }
    }
  }
}

/// The question for another name, over whatever page asked for it.
struct KeptViewNaming: ViewModifier {
  @Bindable var model: KeptViewsModel
  @State private var name = ""

  func body(content: Content) -> some View {
    content
      .alert("Rename", isPresented: isAsking, presenting: model.renaming) { view in
        TextField("Name", text: $name).accessibilityIdentifier("view.name")
        Button("Cancel", role: .cancel) {}
        Button("Save") {
          let name = name
          Task { await model.rename(view, to: name) }
        }
      }
      .onChange(of: model.renaming?.id) { if let view = model.renaming { name = view.name } }
  }

  private var isAsking: Binding<Bool> {
    Binding(get: { model.renaming != nil }, set: { if !$0 { model.renaming = nil } })
  }
}
