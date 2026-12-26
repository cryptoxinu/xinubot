import Look
import SwiftUI

extension View {
  /// What is pulled along a line. A finger has to move sideways first, so that a scroll that begins here changes
  /// nothing; a pointer takes hold at once.
  func pulled(_ pull: @escaping (CGFloat) -> Void) -> some View { modifier(Pulled(pull: pull)) }
}

/// Whether a finger pulls or scrolls. Its first way decides, and it stays decided until it is lifted.
enum Pull: Equatable {
  case undecided, sideways, other

  static let least: CGFloat = Size.target == Size.touch ? Space.ten : 0

  func next(_ way: CGSize) -> Pull {
    guard self == .undecided else { return self }
    return Self.least == 0 || abs(way.width) > abs(way.height) ? .sideways : .other
  }
}

private struct Pulled: ViewModifier {
  let pull: (CGFloat) -> Void
  /// Falls back by itself, also where the page takes the finger away.
  @GestureState private var state = Pull.undecided

  func body(content: Content) -> some View {
    content.gesture(
      DragGesture(minimumDistance: Pull.least)
        .updating($state) { drag, state, _ in state = state.next(drag.translation) }
        .onChanged { drag in
          if state.next(drag.translation) == .sideways { pull(drag.location.x) }
        })
  }
}
