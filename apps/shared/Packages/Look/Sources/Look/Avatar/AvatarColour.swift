import SwiftUI
import XinuCompat

/// The twelve colours of bots. None is near the colour of the app's own mark.
public enum AvatarColour: String, CaseIterable, Codable, Sendable {
  case tomato, tangerine, honey, lime, leaf, teal, sky, pink, berry, cocoa, slate, ink

  var rgb: UInt32 {
    switch self {
    case .tomato: 0xF23A3A
    case .tangerine: 0xFF6A13
    case .honey: 0xF5A30A
    case .lime: 0x8CC21F
    case .leaf: 0x17B95B
    case .teal: 0x0FB5A6
    case .sky: 0x1A8CFF
    case .pink: 0xF0379A
    case .berry: 0xC2255C
    case .cocoa: 0x9A6A3C
    case .slate: 0x6E7480
    case .ink: 0x1C1C1C
    }
  }

  static let inkInTheDark: UInt32 = 0xECECEC

  /// The body of the avatar, and the dot that offers the colour.
  public var body: Color {
    Compat.colour(light: rgb, dark: self == .ink ? Self.inkInTheDark : rgb)
  }

  /// White has less than 3 to 1 on these.
  private var isPale: Bool {
    switch self {
    case .tangerine, .honey, .lime, .leaf, .teal: true
    default: false
    }
  }

  func eyes(_ scheme: ColorScheme, _ contrast: ColorSchemeContrast) -> Color {
    let dark = (self == .ink && scheme == .dark) || (isPale && contrast == .increased)
    return dark ? Tint.darkEye : Tint.eye
  }

  /// The colour of the twelve that is nearest by hue. A grey has no hue and goes to one of the two without.
  public static func nearest(to rgb: UInt32) -> AvatarColour {
    let wanted = Shade(rgb)
    if wanted.saturation < 0.2 { return wanted.value < 0.35 ? .ink : .slate }
    func distance(_ colour: AvatarColour) -> Double {
      let shade = Shade(colour.rgb)
      let gap = abs(shade.hue - wanted.hue)
      // Two of the twelve can share a hue, so the other two parts count a little.
      return min(gap, 360 - gap) + 20 * abs(shade.saturation - wanted.saturation)
        + 20 * abs(shade.value - wanted.value)
    }
    return allCases.filter { $0 != .ink && $0 != .slate }.min { distance($0) < distance($1) }
      ?? .slate
  }
}

/// Hue in degrees, with saturation and value from 0 to 1.
struct Shade {
  let hue: Double
  let saturation: Double
  let value: Double

  init(_ rgb: UInt32) {
    func part(_ shift: UInt32) -> Double { Double((rgb >> shift) & 255) / 255 }
    let (r, g, b) = (part(16), part(8), part(0))
    let high = max(r, g, b)
    let span = high - min(r, g, b)
    value = high
    saturation = high > 0 ? span / high : 0
    guard span > 0 else {
      hue = 0
      return
    }
    let turn: Double =
      if high == r { (g - b) / span } else if high == g { (b - r) / span + 2 } else {
        (r - g) / span + 4
      }
    hue = (turn < 0 ? turn + 6 : turn) * 60
  }
}
