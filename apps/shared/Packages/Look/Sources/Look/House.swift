import SwiftUI
import XinuCompat

/// The light of a lamp, as the house tells it.
public enum LampLight: Equatable, Hashable, Sendable {
  case white(kelvin: Int)
  case colour(hue: Int, saturation: Int)

  /// The five whites that are offered, from a candle to the noon.
  public static let whites: [LampLight] = [2200, 2700, 3500, 4500, 6500].map(LampLight.white)
  /// The six colours: tomato, tangerine, honey, leaf, teal and sky.
  public static let colours: [LampLight] = [
    (0, 76), (22, 93), (39, 96), (145, 88), (175, 92), (210, 90),
  ].map { LampLight.colour(hue: $0.0, saturation: $0.1) }

  /// Said by VoiceOver, as a colour alone says nothing there.
  public var name: String {
    switch self {
    case .white(let kelvin):
      kelvin < 2450
        ? "Candle white"
        : kelvin < 3100
          ? "Warm white"
          : kelvin < 4000 ? "Soft white" : kelvin < 5500 ? "Neutral white" : "Cool white"
    case .colour(let hue, let saturation):
      saturation < 15 ? "White" : Self.names.first { hue < $0.below }?.name ?? "Red"
    }
  }

  private static let names: [(below: Int, name: String)] = [
    (12, "Red"), (32, "Orange"), (65, "Yellow"), (160, "Green"), (192, "Teal"), (255, "Blue"),
    (290, "Violet"), (345, "Pink"),
  ]

  /// How it looks as a dot. A white is mixed from the two that stand beside it.
  var colour: Color {
    switch self {
    case .colour(let hue, let saturation):
      let (low, high, part) = Self.beside(hue, Self.deep.map(\.hue))
      let depth = Self.deep[low].depth * (1 - part) + Self.deep[high].depth * part
      let strength = Double(saturation) / 100
      return Color(
        hue: Double(hue) / 360, saturation: strength, brightness: 1 - depth * strength)
    case .white(let kelvin):
      let (low, high, part) = Self.beside(kelvin, Self.steps.map(\.kelvin))
      return Color(rgb: Self.steps[low].rgb).mix(with: Color(rgb: Self.steps[high].rgb), by: part)
    }
  }

  /// The two steps a number stands between, and how far it is from the first to the second.
  private static func beside(_ number: Int, _ steps: [Int]) -> (low: Int, high: Int, part: Double) {
    let high = steps.firstIndex { $0 >= number } ?? steps.count - 1
    let low = max(0, high - 1)
    let span = Double(max(1, steps[high] - steps[low]))
    return (low, high, min(1, max(0, Double(number - steps[low]) / span)))
  }

  /// Green and teal glare on a screen where red and blue do not, so they are drawn darker, as the palette has them.
  private static let deep: [(hue: Int, depth: Double)] = [
    (0, 0.04), (60, 0.06), (145, 0.3), (175, 0.31), (210, 0), (360, 0.04),
  ]

  private static let steps: [(kelvin: Int, rgb: UInt32)] = [
    (2200, 0xFFB56B), (2700, 0xFFD3A1), (3500, 0xFFE8CF), (4500, 0xF4F1EA), (6500, 0xDCE9FF),
  ]
}

/// The colour of a lamp before its state. The only colour on the page.
public struct LampDot: View {
  private let light: LampLight
  @ScaledMetric(relativeTo: .footnote) private var side = Size.House.dot

  public init(_ light: LampLight) { self.light = light }

  public var body: some View {
    Circle().fill(light.colour).overlay {
      Circle().strokeBorder(Tint.hairline, lineWidth: Size.line)
    }
    .frame(width: side, height: side)
    .accessibilityHidden(true)
  }
}

/// The disc of a thing with the symbol of its kind: black when it is on.
public struct KindDisc: View {
  public enum Look: Sendable { case on, off, silent, unknown }
  public enum Place: Sendable {
    case tile, strip, sheet

    var side: CGFloat {
      switch self {
      case .tile: Size.House.disc
      case .strip: Size.House.stripDisc
      case .sheet: Size.House.sheetDisc
      }
    }
    var font: Font {
      switch self {
      case .tile: Letters.kindSymbol
      case .strip: Letters.stripSymbol
      case .sheet: Letters.sheetSymbol
      }
    }
  }

  private let symbol: String
  private let look: Look
  private let isWaiting: Bool
  private let place: Place

  public init(_ symbol: String, _ look: Look, isWaiting: Bool = false, place: Place = .tile) {
    self.symbol = symbol
    self.look = look
    self.isWaiting = isWaiting
    self.place = place
  }

  public var body: some View {
    Image(systemName: symbol).font(place.font).symbolRenderingMode(.monochrome)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .foregroundStyle(ink)
      .opacity(look == .silent ? Fade.silent : 1)
      .frame(width: place.side, height: place.side)
      .background(look == .on ? Tint.ink : Tint.fillSoft, in: .circle)
      .overlay {
        if isWaiting {
          Circle().inset(by: -Self.gap - Self.line / 2).stroke(Tint.faint, lineWidth: Self.line)
            .transition(.opacity)
        }
      }
      .accessibilityHidden(true)
  }

  private var ink: Color {
    switch look {
    case .on: Tint.onInk
    case .off, .silent: Tint.ink
    case .unknown: Tint.danger
    }
  }

  private static let line: CGFloat = 1.5
  private static let gap: CGFloat = 2.5
}
