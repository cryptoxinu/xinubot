import Look
import SwiftUI
import XinuProtocol

struct TextBlock: View {
  let block: ProseBlock

  var body: some View {
    if block.kind == .warning {
      KitNote(symbol: "exclamationmark.triangle", isDanger: true) { words }
    } else {
      words.letters(.text).foregroundStyle(Tint.text2).wraps()
    }
  }

  private var words: Text {
    guard let strong = block.strong, !strong.isEmpty else { return Text(verbatim: block.text) }
    let bold = Text(verbatim: strong).fontWeight(.medium).foregroundStyle(Tint.ink)
    return Text("\(bold) \(Text(verbatim: block.text))")
  }
}

/// A quiet box with a sign: a warning, a part that is missing, a part that is not built yet.
struct KitNote<Words: View>: View {
  let symbol: String
  var isDanger = false
  @ViewBuilder let words: Words

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.ten) {
      Image(systemName: symbol).font(KitSymbol.warning)
        .foregroundStyle(isDanger ? Tint.danger : Tint.text2).accessibilityHidden(true)
      words.letters(.small).foregroundStyle(Tint.text2).wraps()
    }
    .padding(.horizontal, Space.m).padding(.vertical, Space.ten)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Tint.fillSoft, in: .kit(KitCorner.note))
    .accessibilityElement(children: .combine)
  }
}

extension View {
  /// Never cut, on as many lines as it takes.
  func wraps() -> some View { fixedSize(horizontal: false, vertical: true) }

  /// One line that ends with three dots, and as many as it takes at the largest text sizes.
  func cut() -> some View { modifier(OneLine()) }

  /// One line that is never cut: what stands beside it gives way. In the largest letters it wraps.
  func whole() -> some View { modifier(WholeLine()) }
}

private struct WholeLine: ViewModifier {
  @Environment(\.dynamicTypeSize) private var size

  func body(content: Content) -> some View {
    content.fixedSize(horizontal: !size.isAccessibilitySize, vertical: true)
  }
}

private struct OneLine: ViewModifier {
  @Environment(\.dynamicTypeSize) private var size

  func body(content: Content) -> some View {
    if size.isAccessibilitySize { content.wraps() } else { content.lineLimit(1) }
  }
}
