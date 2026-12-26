import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// A card that was opened whole. In the window of the Mac it lies beside the talk, so that the owner can read what was
/// said about it while they change it.
struct CardPanel: View {
  let route: SurfaceRoute
  let stage: Stage
  let workspace: Workspace
  let roster: RosterModel

  var body: some View {
    if let id = route.parameters[Self.card] {
      OpenedCard(
        id: id, thread: route.parameters[Self.thread], stage: stage, workspace: workspace,
        roster: roster, place: .panel
      ) {}
    }
  }

  private static let card = "id"
  private static let thread = "thread"

  static func route(to id: CardId, in talk: ThreadId?) -> SurfaceRoute {
    var parameters = [card: id]
    parameters[thread] = talk
    return SurfaceRoute(surface: Stage.cardSurface, parameters: parameters)
  }
}

/// The frame of that panel, also while the card is read and when it is gone.
struct CardPanelFrame<Content: View, Foot: View>: View {
  let bot: BotFace
  let kind: String?
  @ViewBuilder let content: Content
  @ViewBuilder let foot: Foot
  @Environment(Desk.self) private var desk: Desk?
  @State private var title: PageTitle?

  private var expand: (() -> Void)? {
    guard let desk, desk.isFull || !desk.panelCoversTalk else { return nil }
    return { desk.fill(!desk.isFull) }
  }

  var body: some View {
    SidePanel(
      bot, state: .idle, title: Text(verbatim: title?.title ?? kind ?? ""),
      line: Text(verbatim: title?.note ?? bot.name), isFull: desk?.isFull == true,
      expand: expand, close: { desk?.closePanel() }
    ) {
      content.padding(.horizontal, Space.xs).padding(.vertical, Space.m)
        .frame(maxWidth: Size.column).frame(maxWidth: .infinity)
    } foot: {
      foot
    }
    .onPreferenceChange(PageTitle.self) { title = $0 }
    .accessibilityElement(children: .contain).accessibilityIdentifier("card.panel")
  }
}
