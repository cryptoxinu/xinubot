import SwiftUI
import XinuCompat

extension AccessibilityTraits {
  /// For words that stand in the place of several parts. On the Mac an element that is neither a control nor a picture
  /// has no role until it is called text. The phone needs no role, and takes a text for one that has to grow.
  public static var words: AccessibilityTraits { Compat.isPhone ? [] : .isStaticText }
}

extension View {
  /// A part of the Mac's window by its name, so that VoiceOver goes from one part to the next. The phone shows one at a
  /// time.
  @ViewBuilder public func landmark(_ name: LocalizedStringKey) -> some View {
    if Compat.isPhone {
      self
    } else {
      accessibilityElement(children: .contain).accessibilityLabel(Text(name))
    }
  }

  /// Several parts that belong together and have no name to be read, such as a message and what hangs on it.
  @ViewBuilder public func partsTogether() -> some View {
    if Compat.isPhone { self } else { accessibilityElement(children: .contain) }
  }

  /// A percentage that is drawn by hand and moved by tens. On the phone a swipe up or down moves it. On the Mac such a
  /// thing has no role of its own, so VoiceOver gets a slider in its place.
  @ViewBuilder func goesUpAndDown(
    _ name: Text, _ value: Text, at level: Int, pick: @escaping (Int) -> Void
  ) -> some View {
    if Compat.isPhone {
      accessibilityElement().accessibilityLabel(name).accessibilityValue(value)
        .accessibilityAdjustableAction { direction in
          switch direction {
          case .increment: pick(min(100, (level / 10 + 1) * 10))
          case .decrement: pick(max(0, ((level + 9) / 10 - 1) * 10))
          @unknown default: break
          }
        }
    } else {
      accessibilityRepresentation {
        Slider(
          value: Binding(get: { Double(level) }, set: { pick(Int($0.rounded())) }), in: 0...100,
          step: 10
        ) { name }
        .accessibilityValue(value)
      }
    }
  }

  /// On the Mac a field is as high as its line, and the pointer needs more. What is drawn around it, by so much on each
  /// side, takes a click for it.
  @ViewBuilder public func takesClicks(across: CGFloat = 0, down: CGFloat) -> some View {
    if Compat.isPhone { self } else { modifier(TakesClicks(across: across, down: down)) }
  }
}

private struct TakesClicks: ViewModifier {
  let across: CGFloat
  let down: CGFloat
  @FocusState private var isTyping: Bool

  func body(content: Content) -> some View {
    content.focused($isTyping)
      .background {
        ClickArea { isTyping = true }.padding(.horizontal, -across).padding(.vertical, -down)
      }
  }
}

/// A box to tick, with its words. The one of the Mac is lower than the pointer needs, so the ground above and below it
/// ticks it too, and VoiceOver gets the whole of it.
public struct CheckLine: View {
  private let words: Text
  @Binding private var isOn: Bool

  public init(_ words: Text, isOn: Binding<Bool>) {
    self.words = words
    _isOn = isOn
  }

  public var body: some View {
    if Compat.isPhone {
      box
    } else {
      box.frame(minHeight: Size.pointer)
        .background { ClickArea { isOn.toggle() } }
        .accessibilityRepresentation { box }
    }
  }

  private var box: some View { Toggle(isOn: $isOn) { words } }
}

/// Clear ground around a field. VoiceOver goes to the field itself.
public struct ClickArea: View {
  private let act: () -> Void

  public init(act: @escaping () -> Void) { self.act = act }

  public var body: some View {
    Color.clear.contentShape(.rect).onTapGesture(perform: act).accessibilityHidden(true)
  }
}
