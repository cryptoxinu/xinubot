import Look
import SwiftUI
import XinuCompat

/// Before the first pairing.
public struct WelcomeScreen: View {
  private let wasRevoked: Bool
  private let start: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  public init(wasRevoked: Bool, start: @escaping () -> Void) {
    self.wasRevoked = wasRevoked
    self.start = start
  }

  public var body: some View {
    ZStack {
      Tint.canvas.ignoresSafeArea()
      // The largest letters need the whole page.
      if !textSize.isAccessibilitySize { Crowd() }
      ViewThatFits(in: .vertical) {
        if textSize.isAccessibilitySize {
          VStack(spacing: Space.xl) {
            FirstBots(state: .idle)
            words
          }
        } else {
          FirstPlace.welcome { words }
        }
        words
        ScrollView { words.padding(.vertical, Space.xxl) }
      }
      .ignoresSafeArea(edges: textSize.isAccessibilitySize ? [] : .all)
    }
  }

  private var words: some View {
    VStack(spacing: 0) {
      VStack(spacing: Space.xs) {
        Text(verbatim: "Xinu Bot").heroLetters().accessibilityAddTraits(.isHeader)
        Text("Your own bots, on your own Mac.").foregroundStyle(Tint.text2)
        if wasRevoked {
          Text(
            "This \(Compat.deviceWord) was removed on another device. Its keys and everything it held are gone."
          )
          .foregroundStyle(Tint.text2).padding(.top, Space.s)
          .accessibilityIdentifier("welcome.revoked")
        }
      }
      .font(Letters.message).multilineTextAlignment(.center)
      // The bots may live on another Mac than the one with this window.
      Pill(
        Compat.isPhone ? "Pair with your Mac" : "Pair with your bots", size: .large,
        id: "welcome.pair", action: start
      )
      .frame(maxWidth: Compat.isPhone ? nil : Size.Mac.computer)
      .padding(.top, Space.xxl + Space.card)
    }
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.welcome)
    .frame(maxWidth: Size.column).frame(maxWidth: .infinity)
  }
}
