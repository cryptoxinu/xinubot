import SwiftUI
import XinuCards

/// A calm page: a few words in the middle and its buttons at the bottom.
struct Steps<Content: View, Buttons: View>: View {
  @ViewBuilder let content: Content
  @ViewBuilder let buttons: Buttons

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: Space.card) { content }
          .font(Letters.message).multilineTextAlignment(.center).foregroundStyle(Tint.ink)
          .padding(.horizontal, Space.xl).padding(.vertical, Space.page)
          .frame(maxWidth: Size.column)
          .frame(maxWidth: .infinity, minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .safeAreaInset(edge: .bottom) { StepButtons { buttons } }
    .background(Tint.canvas)
  }
}

/// The buttons at the foot of such a page, the main one on top.
struct StepButtons<Buttons: View>: View {
  @ViewBuilder let buttons: Buttons

  var body: some View {
    VStack(spacing: Space.ten) { buttons }
      .padding(.horizontal, Space.composer)
      .frame(maxWidth: Size.column)
  }
}
