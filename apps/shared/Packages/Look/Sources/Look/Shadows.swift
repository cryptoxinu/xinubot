import SwiftUI

/// What lifts a thing off the canvas: always a fine line, so that an edge reads on white, with soft shadows below it.
public enum Shadow: Sendable {
  /// The header and the composer where the system gives no glass.
  case float
  case card
  /// Menus, and the sheet of the Mac.
  case pop
  case sheet

  struct Layer {
    let y: CGFloat
    let blur: CGFloat
    var spread: CGFloat = 0
    let ink: Double
  }

  func line(_ scheme: ColorScheme) -> Color {
    switch (self, scheme) {
    case (.pop, .dark): Color.white.opacity(0.16)
    case (_, .dark): Color.white.opacity(0.14)
    case (.card, _): Self.ink.opacity(0.13)
    default: Self.ink.opacity(0.10)
    }
  }

  func layers(_ scheme: ColorScheme) -> [Layer] {
    let isDark = scheme == .dark
    return switch self {
    case .float:
      [
        Layer(y: 2, blur: 6, ink: isDark ? 0.3 : 0.05),
        Layer(y: 10, blur: 24, spread: 6, ink: isDark ? 0.5 : 0.13),
      ]
    case .card: isDark ? [] : [Layer(y: 2, blur: 8, ink: 0.035)]
    case .pop:
      (isDark ? [] : [Layer(y: 0, blur: 4, ink: 0.07)])
        + [Layer(y: 12, blur: 32, spread: 4, ink: isDark ? 0.6 : 0.16)]
    case .sheet: [Layer(y: -8, blur: 40, spread: 8, ink: isDark ? 0.6 : 0.22)]
    }
  }

  private static let ink = Color(red: 28 / 255, green: 28 / 255, blue: 28 / 255)

  /// So far a card is seen outside its own edge: its line, and its shadow below.
  public static let cardReach: CGFloat = 10

  func colour(_ layer: Layer, _ scheme: ColorScheme) -> Color {
    (scheme == .dark || self == .pop ? Color.black : Self.ink).opacity(layer.ink)
  }
}

/// A solid shape with its line and its shadows.
private struct Lifted<Outline: InsettableShape>: ViewModifier {
  let shadow: Shadow
  let outline: Outline
  let fill: Color
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    content.background {
      ZStack {
        ForEach(Array(shadow.layers(scheme).enumerated()), id: \.offset) { _, layer in
          // What casts the shadow is hidden under the shape itself.
          outline.inset(by: layer.spread).fill(fill)
            .shadow(color: shadow.colour(layer, scheme), radius: layer.blur / 2, y: layer.y)
        }
        // Half of the stroke lies under the shape, so the line stands just outside its edge.
        // At the two ends of a pill a sharp join would stand out as a stroke of its own.
        outline.stroke(
          shadow.line(scheme), style: StrokeStyle(lineWidth: Size.line * 2, lineJoin: .round))
        outline.fill(fill)
      }
    }
  }
}

extension View {
  public func lifted(
    _ shadow: Shadow, in outline: some InsettableShape, fill: Color = Tint.raised
  ) -> some View {
    modifier(Lifted(shadow: shadow, outline: outline, fill: fill))
  }
}
