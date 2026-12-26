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
            ? "Make the first one with the plus at the top."
            : "They show up when your Mac can be reached."))
    }
    .padding(.horizontal, Space.xl)
  }
}
