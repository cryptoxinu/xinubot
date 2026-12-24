import SwiftUI
import XinuCards

/// A calm page: a few words in the middle and its buttons at the bottom.
struct Steps<Content: View, Buttons: View>: View {
  @ViewBuilder let content: Content
  @ViewBuilder let buttons: Buttons

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: Space.l) { content }
          .multilineTextAlignment(.center)
          .padding(Space.xl)
          .frame(maxWidth: Size.reading)
          .frame(maxWidth: .infinity, minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .safeAreaInset(edge: .bottom) {
      VStack(spacing: Space.s) { buttons }
        .padding(.horizontal, Space.xl).padding(.bottom, Space.l)
        .frame(maxWidth: Size.reading)
    }
    .background(Tint.canvas)
  }
}

/// The one symbol of such a page.
struct StepMark: View {
  let symbol: String
  let tint: Color

  var body: some View {
    Image(systemName: symbol).font(Letters.largeSymbol).imageScale(.large).foregroundStyle(tint)
      .accessibilityHidden(true)
  }
}

struct StepTitle: View {
  let words: LocalizedStringKey

  init(_ words: LocalizedStringKey) { self.words = words }

  var body: some View { Text(words).font(Letters.page).accessibilityAddTraits(.isHeader) }
}
