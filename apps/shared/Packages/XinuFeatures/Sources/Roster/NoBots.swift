import Look
import SwiftUI
import XinuSync

/// Before the first bot, in the list of the phone and in the middle of the window.
struct NoBots: View {
  let link: LinkState

  var body: some View {
    VStack(spacing: Space.card) {
      FirstBots(state: link.isOutOfReach ? .asleep : .idle)
      HeroWords(
        title: Text("No bots yet"),
        line: Text(
          link.isLive
            ? "Bots that you make on your Mac show up here."
            : "They show up when your Mac can be reached."))
    }
    .padding(.horizontal, Space.xl)
  }
}
