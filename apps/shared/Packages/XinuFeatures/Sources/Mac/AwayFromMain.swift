import Look
import SwiftUI
import XinuCards
import XinuSync

/// What a view needs that stands outside of the main window. Whatever would lie over the app, a decision to sign above
/// all, has its place there and nowhere else, so then that window comes forward.
struct AwayFromMain: ViewModifier {
  let workspace: Workspace
  let stage: Stage
  let showMain: @MainActor () -> Void
  @Environment(\.appearsActive) private var isInFront

  func body(content: Content) -> some View {
    content
      .tint(Tint.ink)
      .background(Tint.canvas)
      .environment(\.avatarsHoldStill, true)
      .environment(\.scenePhase, isInFront ? .active : .inactive)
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
      .outOfReach(stage.signing != nil)
      .onChange(of: needsMain) { _, needs in if needs { showMain() } }
  }

  private var needsMain: Bool {
    stage.signing != nil || stage.link != nil || stage.problem != nil || stage.surface != nil
      || stage.opened != nil || stage.page != nil || stage.pageSurface != nil
      || stage.pageView != nil || stage.rule != nil || stage.talk != nil
  }
}
