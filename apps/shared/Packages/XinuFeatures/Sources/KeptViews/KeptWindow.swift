import Look
import SwiftUI
import XinuCards
import XinuKit
import XinuProtocol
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
  @State private var stage: Stage
  @State private var note: String?

  public init(
    _ view: KeptView, client: Client, workspace: Workspace, desk: Desk,
    showMain: @escaping @MainActor () -> Void
  ) {
    self.view = view
    self.client = client
    self.workspace = workspace
    self.desk = desk
    self.showMain = showMain
    let shared = desk.stage.flatMap { $0.host === workspace ? $0 : nil }
    _stage = State(initialValue: shared ?? Stage(host: workspace, catalog: Catalog(registrations)))
  }

  public var body: some View {
    if case .open(let current) = client.phase, current === workspace, !client.isCovered,
      client.pairing == nil, client.offering == nil, view.removedAt == nil
    {
      let bot = face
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
      .onChange(of: stage.link) { if stage.link != nil { bringForward() } }
      .onChange(of: stage.problem) { if stage.problem != nil { bringForward() } }
      .onChange(of: desk.roster.map(ObjectIdentifier.init)) { handOver() }
    } else {
      Cover()
    }
  }

  /// A link still needs the app's confirmation, even if this is the only window left.
  private func bringForward() {
    showMain()
    handOver()
  }

  private func handOver() {
    guard let main = desk.stage, main !== stage, main.host === workspace else { return }
    if let link = stage.link {
      stage.link = nil
      main.follow(link.url)
    }
    if let problem = stage.problem {
      stage.problem = nil
      main.problem = problem
    }
  }

  private var face: BotFace {
    if let roster = desk.roster, roster.workspace === workspace { return roster.face(of: view) }
    return BotFace(slug: view.bot, name: Words.space(view.bot))
  }
}
