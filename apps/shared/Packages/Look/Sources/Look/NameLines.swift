import SwiftUI

extension View {
  /// A name stands on one line and is cut at its end. At the largest text sizes one line holds half a word, so there it
  /// gets two more and may become smaller, and all of it is read.
  public func nameLines() -> some View { modifier(NameLines()) }
}

private struct NameLines: ViewModifier {
  @Environment(\.dynamicTypeSize) private var textSize

  func body(content: Content) -> some View {
    let isLargest = textSize.isAccessibilitySize
    content.exactly().lineLimit(isLargest ? 3 : 1).minimumScaleFactor(
      isLargest ? Fade.shrinkName : 1)
  }
}
