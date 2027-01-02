import Look
import SwiftUI
import XinuCompat

/// A calm page: a few words in the middle and its buttons at the bottom.
struct Steps<Content: View, Buttons: View>: View {
  @ViewBuilder let content: Content
  @ViewBuilder let buttons: Buttons
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: Space.card) {
          content
          if textSize.isAccessibilitySize { StepButtons { buttons }.padding(.top, Space.l) }
        }
        // It scrolls, so no title has to be cut to one line.
        .fixedSize(horizontal: false, vertical: true)
        .font(Letters.message).multilineTextAlignment(.center).foregroundStyle(Tint.ink)
        .padding(.horizontal, Space.xl).padding(.vertical, Space.page)
        .frame(maxWidth: Size.column)
        .frame(maxWidth: .infinity, minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .safeAreaInset(edge: .bottom) {
      if !textSize.isAccessibilitySize { StepButtons { buttons } }
    }
    .background(Tint.canvas)
  }
}

/// The buttons at the foot of such a page, the main one on top. With large letters they come after the words instead,
/// because both would not fit. On the Mac they are as wide as the one of the first screen.
struct StepButtons<Buttons: View>: View {
  @ViewBuilder let buttons: Buttons

  var body: some View {
    VStack(spacing: Space.ten) { buttons }
      .frame(maxWidth: Compat.isPhone ? Size.column : Size.Mac.computer)
      .padding(.horizontal, Space.composer)
  }
}
