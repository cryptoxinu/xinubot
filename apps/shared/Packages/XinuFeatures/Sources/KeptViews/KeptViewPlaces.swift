import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuKit
import XinuProtocol
import XinuSync

/// The kept views that the owner put on Home, between the pinned bots and the rows.
struct KeptTiles: View {
  let model: KeptViewsModel
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void

  var body: some View {
    let views = model.onHome
    if !views.isEmpty {
      ScrollView(.horizontal) {
        // What is not on the screen is not read.
        LazyHStack(alignment: .top, spacing: Space.s) {
          ForEach(views, id: \.id) { view in
            let bot = roster.face(of: view)
            Button {
              go(.view(view.id))
            } label: {
              KeptTile(view: view, bot: bot, stage: stage)
            }
            .buttonStyle(RowStyle())
            .contextMenu { KeptViewItems(id: view.id, bot: bot, model: model, stage: stage) }
            .accessibilityIdentifier("home.view.\(view.id)")
          }
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.xs)
        .fixedSize(horizontal: false, vertical: true)
      }
      .scrollIndicators(.hidden).scrollClipDisabled()
      .padding(.bottom, Space.m)
      .accessibilityElement(children: .contain).accessibilityIdentifier("home.views")
    }
  }
}

/// A kept view, small: on Home, and on the screen of the system that draws it.
struct KeptTile: View {
  let view: KeptView
  let bot: BotFace
  @State private var reader: ViewReader

  init(view: KeptView, bot: BotFace, stage: Stage) {
    self.view = view
    self.bot = bot
    _reader = State(initialValue: ViewReader.of(view, bot: bot, stage))
  }

  var body: some View {
    KitTile(view.name, bot: bot, model: reader.isMissing ? nil : reader.model)
      .task(id: view.rev) { await reader.follow(view.rev) }
  }
}

/// The same in the sidebar of the Mac, as rows.
struct KeptSideRows: View {
  let model: KeptViewsModel
  let views: [KeptView]
  let roster: RosterModel
  let stage: Stage
  let desk: Desk

  static func row(_ view: KeptView, bot: BotFace, now: Date) -> SideRow {
    SideRow(
      bot, title: view.name, state: .idle, line: bot.name, rank: .plain,
      time: Words.when(Date(millis: view.changedAt), now: now))
  }

  var body: some View {
    ForEach(views, id: \.id) { view in
      let bot = roster.face(of: view)
      let isOpen = desk.spot == .page(.view(view.id))
      Button {
        desk.go(to: .view(view.id))
      } label: {
        Self.row(view, bot: bot, now: roster.workspace.now())
      }
      .buttonStyle(HoverStyle(.row, isOpen: isOpen))
      .padding(.horizontal, Space.s)
      .contextMenu { KeptViewItems(id: view.id, bot: bot, model: model, stage: stage) }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(isOpen ? .isSelected : [])
      .accessibilityIdentifier("home.view.\(view.id)")
    }
  }
}

/// The kept views that stand over the talk with their bot.
struct KeptPins: View {
  let views: [KeptView]
  let bot: BotFace
  let model: KeptViewsModel
  let stage: Stage
  let go: (Place) -> Void

  var body: some View {
    if !views.isEmpty {
      ScrollView(.horizontal) {
        HStack(spacing: Space.s) {
          ForEach(views, id: \.id) { view in
            Pill(.pale, size: .small, id: "thread.view.\(view.id)") {
              go(.view(view.id))
            } words: {
              HStack(spacing: Space.xs) {
                Image(systemName: "pin.fill").font(Letters.wordSymbol).accessibilityHidden(true)
                Text(verbatim: view.name).lineLimit(1)
              }
            }
            .contextMenu { KeptViewItems(id: view.id, bot: bot, model: model, stage: stage) }
          }
        }
        .padding(.horizontal, Space.page)
      }
      .defaultScrollAnchor(.center, for: .alignment)
      .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// On the page of a bot: what the owner keeps of it, and what they can still bring back.
struct KeptViewRows: View {
  let bot: BotFace
  let model: KeptViewsModel
  let stage: Stage
  let now: Date
  let go: (Place) -> Void

  var body: some View {
    let views = model.views(of: bot.slug)
    let removed = model.removed[bot.slug] ?? []
    if !views.isEmpty || !removed.isEmpty {
      GroupLabel("Kept").padding(.top, Space.m)
      ForEach(views, id: \.id) { view in
        Button {
          go(.view(view.id))
        } label: {
          ListRow(
            Text(verbatim: view.name),
            line: Text(verbatim: KeptViewWords.changed(view, now: now))
          ) {
            EmptyView()
          } end: {
            Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
          }
        }
        .buttonStyle(RowStyle())
        .contextMenu { KeptViewItems(id: view.id, bot: bot, model: model, stage: stage) }
        .accessibilityIdentifier("view.\(view.id)")
      }
      ForEach(removed, id: \.id) { view in
        ListRow(Text(verbatim: view.name), line: Text("Removed")) {
          EmptyView()
        } end: {
          QuietAction(.bringBack, id: "view.restore.\(view.id)") {
            Task { await model.restore(view) }
          }
          .disabled(model.busy.contains(view.id))
        }
      }
    }
  }
}

/// A kept view on a page of its own, whether or not the talk it was made in is on this device.
struct KeptViewPage: View {
  let id: ViewId
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  let close: () -> Void
  @Environment(KeptViewsModel.self) private var model: KeptViewsModel?

  var body: some View {
    Group {
      if let view = model?.view(id) {
        OpenedCard(
          id: view.cardId, thread: view.threadId, stage: stage, workspace: workspace,
          roster: roster, place: .page, known: view, close: close)
      } else if model?.views != nil {
        Hero(
          .app, state: .idle, title: Text("This is not kept any more"),
          line: Text("The page of its bot has what you removed in the last 30 days.")
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Tint.canvas)
        .safeAreaBar(edge: .top, spacing: 0) {
          HeaderBar {
            if Compat.isPhone {
              RoundButton("Back", "chevron.left", id: "header.back", action: close)
            }
          }
        }
        .accessibilityIdentifier("view.gone")
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Tint.canvas)
      }
    }
  }
}

extension RosterModel {
  func face(of view: KeptView) -> BotFace {
    entry(view.bot)?.face ?? BotFace(slug: view.bot, name: Words.space(view.bot))
  }
}
