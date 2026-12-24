import SwiftUI

/// The inside of a sheet that is as high as what it says. A long one scrolls, and its buttons stay at the bottom.
public struct AskSheet<Content: View, Buttons: View>: View {
  private let alignment: HorizontalAlignment
  private let content: Content
  private let buttons: Buttons
  @State private var contentHeight: CGFloat = 0
  @State private var buttonsHeight: CGFloat = 0

  public init(
    alignment: HorizontalAlignment = .center, @ViewBuilder content: () -> Content,
    @ViewBuilder buttons: () -> Buttons
  ) {
    self.alignment = alignment
    self.content = content()
    self.buttons = buttons()
  }

  public var body: some View {
    ScrollView {
      VStack(alignment: alignment, spacing: Space.m) { content }
        .foregroundStyle(Tint.ink)
        .frame(maxWidth: .infinity, alignment: Alignment(horizontal: alignment, vertical: .center))
        .padding(.horizontal, Space.page).padding(.top, Self.head)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: Space.ten) { buttons }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Space.page).padding(.top, Space.page)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { buttonsHeight = $0 }
    }
    .presentationDetents([.height(max(Self.smallest, contentHeight + buttonsHeight))])
  }

  /// Below the grabber.
  private static var head: CGFloat { 34 }
  private static var smallest: CGFloat { 120 }
}
