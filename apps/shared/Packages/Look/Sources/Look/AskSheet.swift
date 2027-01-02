import SwiftUI

/// A sheet that is as high as what it says. A long one scrolls, and its buttons stay at the bottom. With the largest
/// letters the buttons would take half of the sheet and cover the words, so there they come after the words.
public struct FittedSheet<Content: View, Foot: View>: View {
  private let id: String
  private let end: String
  private let onEnd: ((Bool) -> Void)?
  private let content: Content
  private let foot: (@escaping () -> Void) -> Foot
  @State private var contentHeight: CGFloat = 0
  @State private var footHeight: CGFloat = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.isTryOut) private var isTryOut

  /// `onEnd` hears whether the end of the content is on screen. Another `end` is a new one, which has to come on screen
  /// again. The foot gets a way to go there.
  public init(
    id: String = "", end: String = "end", onEnd: ((Bool) -> Void)? = nil,
    @ViewBuilder content: () -> Content,
    @ViewBuilder foot: @escaping (_ toEnd: @escaping () -> Void) -> Foot
  ) {
    self.id = id
    self.end = end
    self.onEnd = onEnd
    self.content = content()
    self.foot = foot
  }

  public var body: some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          content
          Color.clear.frame(height: Size.line)
            .onScrollVisibilityChange(threshold: 0.5) { onEnd?($0) }
            .id(end)
            .accessibilityHidden(true)
          if textSize.isAccessibilitySize { buttons(scroll).padding(.bottom, Space.page) }
        }
        .foregroundStyle(Tint.ink)
        .padding(.horizontal, Space.page).padding(.top, Self.head)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .accessibilityIdentifier(id)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        Group {
          if !textSize.isAccessibilitySize {
            buttons(scroll).padding(.horizontal, Space.page).background(Tint.raised)
          }
        }
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { footHeight = $0 }
      }
    }
    .presentationDetents([.height(max(Self.smallest, contentHeight + footHeight) + band)])
  }

  private func buttons(_ scroll: ScrollViewProxy) -> some View {
    foot {
      withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
        scroll.scrollTo(end, anchor: .bottom)
      }
    }
    .frame(maxWidth: .infinity)
  }

  private var band: CGFloat { isTryOut ? Size.banner + Space.l : 0 }
  /// Below the grabber.
  private static var head: CGFloat { 30 }
  private static var smallest: CGFloat { 120 }
}

/// A question with its buttons below each other.
public struct AskSheet<Content: View, Buttons: View>: View {
  private let alignment: HorizontalAlignment
  private let content: Content
  private let buttons: Buttons

  public init(
    alignment: HorizontalAlignment = .center, @ViewBuilder content: () -> Content,
    @ViewBuilder buttons: () -> Buttons
  ) {
    self.alignment = alignment
    self.content = content()
    self.buttons = buttons()
  }

  public var body: some View {
    FittedSheet {
      VStack(alignment: alignment, spacing: Space.m) { content }
        .frame(maxWidth: .infinity, alignment: Alignment(horizontal: alignment, vertical: .center))
        .padding(.top, Space.xs)
    } foot: { _ in
      VStack(spacing: Space.ten) { buttons }.multilineTextAlignment(.center)
        .padding(.top, Space.page)
    }
  }
}
