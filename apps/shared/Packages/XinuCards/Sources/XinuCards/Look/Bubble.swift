import SwiftUI

/// The owner's words.
public struct Bubble: View {
  private let text: String

  public init(_ text: String) { self.text = text }

  public var body: some View {
    Text(verbatim: text).lineSpacing(Space.hair)
      .foregroundStyle(Tint.onBubble)
      .textSelection(.enabled)
      .padding(.horizontal, Space.l - Space.hair)
      .padding(.vertical, Space.s + Space.hair)
      .ground(.bubble)
  }
}
