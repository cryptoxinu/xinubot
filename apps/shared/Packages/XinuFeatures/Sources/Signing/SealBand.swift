import SwiftUI
import XinuCards

/// The head of the signing sheet: its own colour from edge to edge, the seal, and fine lines as on a banknote. No card,
/// table or picture of a bot reaches this place or this colour.
struct SealBand: View {
  let title: LocalizedStringKey
  let close: () -> Void

  var body: some View {
    HStack(spacing: Space.s) {
      Image(systemName: Mark.seal).imageScale(.large).accessibilityHidden(true)
      Text(title).font(.headline).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
      Button("Close", systemImage: "xmark", action: close)
        .labelStyle(.iconOnly)
        .font(.body.weight(.semibold))
        .frame(minWidth: Size.touch, minHeight: Size.touch)
        .contentShape(.rect)
        .buttonStyle(.plain)
        .accessibilityIdentifier("signing.close")
    }
    .foregroundStyle(Tint.onSeal)
    .padding(.leading, Space.l)
    .padding(.trailing, Space.s)
    .padding(.vertical, Space.s)
    .frame(maxWidth: .infinity)
    .background {
      ZStack {
        Tint.seal
        Guilloche().opacity(0.28)
      }.ignoresSafeArea()
    }
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }
}

private struct Guilloche: View {
  private static let lines = 9

  var body: some View {
    Canvas { context, size in
      for line in 0..<Self.lines {
        let phase = Double(line) / Double(Self.lines) * 2 * .pi
        var path = Path()
        for x in stride(from: 0, through: size.width, by: 3) {
          let turn = x / 46 + phase
          let y = size.height / 2 * (1 + sin(turn) * 0.8 * cos(x / 190 + phase / 2))
          if x == 0 {
            path.move(to: CGPoint(x: x, y: y))
          } else {
            path.addLine(to: CGPoint(x: x, y: y))
          }
        }
        context.stroke(path, with: .color(Tint.onSeal), lineWidth: 0.6)
      }
    }
    .accessibilityHidden(true)
  }
}
