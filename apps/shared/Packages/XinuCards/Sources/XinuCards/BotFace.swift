import SwiftUI
import XinuCompat
import XinuProtocol

/// Name, colour and picture of a bot, as its own files give them.
public struct BotFace: Sendable, Equatable {
  public let slug: Slug
  public let name: String
  public let symbol: String?
  let rgb: UInt32

  private struct Look: Decodable {
    var colour: String?
    var symbol: String?
  }

  public init(_ bot: BotRecord) {
    let look: Look? = bot.look.flatMap { value in
      (try? JSONEncoder().encode(value)).flatMap {
        try? JSONDecoder().decode(Look.self, from: $0)
      }
    }
    self.init(slug: bot.slug, name: bot.name, colour: look?.colour, symbol: look?.symbol)
  }

  public init(slug: Slug, name: String, colour: String? = nil, symbol: String? = nil) {
    self.slug = slug
    self.name = name
    // A bot cannot wear the marks that the app uses next to a decision.
    self.symbol = symbol.flatMap {
      Self.isReserved($0) || !Compat.symbolExists($0) ? nil : $0
    }
    rgb = Colours.readable(colour.flatMap(Colours.parse) ?? Colours.standing(for: slug))
  }

  /// The app itself, for what no bot said.
  public static let app = BotFace(slug: "", name: "Xinu Bot", colour: "#5F6B73")

  static func isReserved(_ symbol: String) -> Bool {
    ["seal", "checkmark", "lock", "faceid", "touchid", "signature", "key", "xmark", "shield"]
      .contains { symbol.contains($0) }
  }

  public var colour: Color {
    Color(
      .sRGB, red: Colours.part(rgb, 16), green: Colours.part(rgb, 8), blue: Colours.part(rgb, 0))
  }

  var letter: String { name.first.map { String($0).uppercased() } ?? "?" }
}

/// Colours that a bot picked, made fit for a white symbol on top and kept away from the signing colour.
enum Colours {
  private static let standard: [UInt32] = [
    0x2F6FDE, 0x1E8E5A, 0xC2571A, 0xB83B6B, 0x0F7F8C, 0x8A6A12, 0x4C6A85, 0xA8443A,
  ]

  static func standing(for slug: String) -> UInt32 {
    let sum = slug.unicodeScalars.reduce(UInt32(7)) { ($0 &* 31) &+ $1.value }
    return standard[Int(sum) % standard.count]
  }

  static func parse(_ text: String) -> UInt32? {
    guard text.hasPrefix("#"), text.count == 7 else { return nil }
    return UInt32(text.dropFirst(), radix: 16)
  }

  static func part(_ rgb: UInt32, _ shift: UInt32) -> Double { Double((rgb >> shift) & 255) / 255 }

  static func readable(_ rgb: UInt32) -> UInt32 {
    var (hue, saturation, value) = hsv(rgb)
    if saturation > 0.25, abs(hue - hsv(Tint.sealLight).hue) < 0.075 { hue -= 0.12 }
    var result = pack(hue, saturation, value)
    // 3 to 1 is what a large symbol needs.
    while contrastWithWhite(result) < 3, value > 0.1 {
      value -= 0.03
      saturation = min(1, saturation + 0.01)
      result = pack(hue, saturation, value)
    }
    return result
  }

  static func contrastWithWhite(_ rgb: UInt32) -> Double {
    func linear(_ x: Double) -> Double {
      x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
    }
    let light =
      0.2126 * linear(part(rgb, 16)) + 0.7152 * linear(part(rgb, 8))
      + 0.0722 * linear(part(rgb, 0))
    return 1.05 / (light + 0.05)
  }

  static func hsv(_ rgb: UInt32) -> (hue: Double, saturation: Double, value: Double) {
    let (r, g, b) = (part(rgb, 16), part(rgb, 8), part(rgb, 0))
    let high = max(r, g, b)
    let span = high - min(r, g, b)
    guard span > 0 else { return (0, 0, high) }
    let turn: Double =
      if high == r { ((g - b) / span).truncatingRemainder(dividingBy: 6) } else if high == g {
        (b - r) / span + 2
      } else {
        (r - g) / span + 4
      }
    return ((turn < 0 ? turn + 6 : turn) / 6, span / high, high)
  }

  private static func pack(_ hue: Double, _ saturation: Double, _ value: Double) -> UInt32 {
    func channel(_ n: Double) -> UInt32 {
      let k = (n + hue * 6).truncatingRemainder(dividingBy: 6)
      return UInt32(((value - value * saturation * max(0, min(k, 4 - k, 1))) * 255).rounded())
    }
    return channel(5) << 16 | channel(3) << 8 | channel(1)
  }
}

/// A bot's picture: its colour with its symbol, or with its first letter.
public struct Face: View {
  private let bot: BotFace
  @ScaledMetric private var size: CGFloat

  public init(_ bot: BotFace, size: CGFloat = Size.faceSmall) {
    self.bot = bot
    _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
  }

  public var body: some View {
    // It grows with the text, but never so far that it takes the text's place.
    let side = min(size, Size.faceLarge)
    Circle().fill(bot.colour.gradient)
      .overlay {
        Group {
          if let symbol = bot.symbol {
            Image(systemName: symbol).resizable().scaledToFit().frame(
              width: side * 0.5, height: side * 0.5)
          } else {
            Text(bot.letter).font(.system(size: side * 0.46, weight: .semibold, design: .rounded))
          }
        }
        .foregroundStyle(.white)
      }
      .frame(width: side, height: side)
      .accessibilityHidden(true)
  }
}
