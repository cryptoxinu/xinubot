import Look
import SwiftUI
import XinuCards
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

extension EnvironmentValues {
  /// Only a desktop that can open a window offers the action.
  @Entry public var openKeptWindow: (@MainActor @Sendable (ViewId) -> Void)?
}

extension FocusedValues {
  @Entry public var openCurrentView: (() -> Void)?
}

/// Only a kept view, never an arbitrary card or a signing sheet. Its reader, timers and actions belong to the same
/// stage as the talk. The main window may be closed when a view comes back after a lock.
public struct KeptWindowContent: View {
  private let view: KeptView
  private let client: Client
  private let workspace: Workspace
  private let desk: Desk
  private let showMain: @MainActor () -> Void
  let stage: Stage
  @State private var note: String?
  @State private var feedback: TapFeedback?

  public init(
    _ view: KeptView, client: Client, workspace: Workspace, desk: Desk,
    showMain: @escaping @MainActor () -> Void
  ) {
    self.view = view
    self.client = client
    self.workspace = workspace
    self.desk = desk
    self.showMain = showMain
    stage = desk.sharedStage(for: workspace)
  }

  public var body: some View {
    if case .open(let current) = client.phase, current === workspace, !client.isCovered,
      client.pairing == nil, client.offering == nil, view.removedAt == nil
    {
      let bot = face
      VStack(spacing: 0) {
        KitWindow(view.name, bot: bot, note: note) {
          ShownView(
            body: ViewCard(viewId: view.id, rev: view.rev),
            context: CardContext(
              card: view.card,
              status: CardStatus(
                state: .open, link: workspace.link,
                canApprove: false, now: workspace.now()), bot: bot, stage: stage, isInTalk: false),
            place: .page
          )
          .onPreferenceChange(PageTitle.self) { note = $0?.note }
        }
        if let feedback {
          NoteLine(symbol: feedback.symbol, text: Text(verbatim: feedback.words))
            .padding(.horizontal, Space.page).padding(.vertical, Space.s)
            .accessibilityIdentifier("view.window.status")
        }
      }
      .background(Tint.canvas)
      .task(id: view.id) {
        // Any Ask or Step on this view, including one queued before the window opened.
        let tap = Mutation(kind: .other, route: "POST /views/\(view.id)/act")
        for await item in workspace.waiting(tap) { feedback = TapFeedback(item) }
      }
      .tint(Tint.ink)
      .environment(\.avatarsHoldStill, true)
      .environment(
        \.avatarPictures,
        AvatarPictures(isLive: workspace.link.isLive) { [workspace] in
          try? await BotPicture.image($0, in: workspace)
        }
      )
      .environment(
        \.openURL,
        OpenURLAction { url in
          stage.follow(url)
          return .handled
        }
      )
      .outOfReach(desk.isSigning || stage.signing != nil)
      .onChange(of: stage.link) { if stage.link != nil { showMain() } }
      .onChange(of: stage.problem) { if stage.problem != nil { showMain() } }
    } else {
      Cover()
    }
  }

  private var face: BotFace {
    if let roster = desk.roster, roster.workspace === workspace { return roster.face(of: view) }
    return BotFace(slug: view.bot, name: Words.space(view.bot))
  }
}

/// Outside the scrolling page, so the result of a tap is visible even on a long view.
private struct TapFeedback {
  let symbol: String
  let words: String

  init?(_ item: OutboxItem?) {
    guard let item else { return nil }
    symbol = item.isOnItsWay ? "wifi.slash" : "exclamationmark.triangle"
    switch item.state {
    case .queued, .sending: words = String(localized: "Waiting to send")
    case .expired: words = String(localized: "Your answer was not sent in time. Nothing was done.")
    case .refused: words = Words.refusal(item.lastError ?? .unknown(""))
    case .held:
      words = String(localized: "Your answer is from before you paired again, so it was not sent.")
    case .accepted, .kept: return nil
    }
  }
}
