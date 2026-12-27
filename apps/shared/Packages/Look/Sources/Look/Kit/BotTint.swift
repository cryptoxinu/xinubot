import SwiftUI
import XinuCompat

/// Everything that is mixed from the one colour of a bot. A view cannot name any of it.
///
/// A tint is as strong as the design has it wherever words on it stay readable, and weaker where they would not.
public struct BotTint: Sendable {
  private let light: UInt32
  private let dark: UInt32
  /// What is done in the colour of this bot would read as a fault.
  let isNearDanger: Bool

  public init(_ colour: AvatarColour) {
    light = colour.rgb
    dark = colour == .ink ? AvatarColour.inkInTheDark : colour.rgb
    let turn = Shade(colour.rgb).hue - Shade(Tint.Pair.danger.light).hue
    let gap = (turn + 540).truncatingRemainder(dividingBy: 360) - 180
    isNearDanger = colour != .ink && colour != .slate && Self.nearDanger.contains(gap)
  }

  /// In degrees of hue from the red of a fault: crimson, red and orange; no pink, no brown, no yellow.
  private static let nearDanger = -20.0...30.0

  /// What is done, and how far it has come: a check, the way behind it, a bar. Red says "failed" and "stop" only.
  public var done: Color { isNearDanger ? Tint.ink : full }

  /// A check on the colour of what is done.
  public var onDone: Color { isNearDanger ? Tint.onInk : onFull }

  /// Lines, bars, dots, and the ground of a mark. Words never stand on it.
  public var full: Color { Compat.colour(light: light, dark: dark) }

  /// A check on the full colour: white where that reads, else ink.
  public var onFull: Color {
    Compat.colour(light: Self.sign(on: light), dark: Self.sign(on: dark))
  }

  static func sign(on ground: UInt32) -> UInt32 {
    Mix(0xFFFFFF).contrast(Mix(ground)) >= 3 ? 0xFFFFFF : Tint.inkLight
  }

  /// A letter on the full colour, such as the first one of a name. White where it reads, else ink, else black.
  public var wordsOnFull: Color {
    Compat.colour(light: Self.words(on: light), dark: Self.words(on: dark))
  }

  static func words(on ground: UInt32) -> UInt32 {
    [0xFFFFFF, Tint.inkLight].first { Mix($0).contrast(Mix(ground)) >= readable } ?? 0
  }

  func seatMix(isDark: Bool) -> Mix {
    let share = most(isDark ? 0.42 : 0.16, isDark: isDark, words: 1)
    return Mix(isDark ? dark : light).over(Self.ground(isDark), share)
  }

  static let lanes = [0.42, 0.20]

  func part(_ wanted: Double) -> Color {
    Compat.colour(
      light: light, dark: dark,
      opacity: (share(wanted, isDark: false), share(wanted, isDark: true)))
  }

  /// The strength of a value from 1 to 4.
  public func level(_ level: Int) -> Color {
    part(Self.levels[min(max(level, 1), Self.levels.count) - 1])
  }

  static let levels = [0.16, 0.30, 0.44, 0.58]

  /// What the levels are after the strongest one was made readable. All four keep their distance.
  func share(_ wanted: Double, isDark: Bool) -> Double {
    let strongest = Self.levels[Self.levels.count - 1]
    let most = most(strongest, isDark: isDark, words: 1)
    return wanted * most / strongest
  }

  /// The one block that leads, solid so that no line shines through.
  public var lead: Color {
    Compat.colour(light: leadMix(isDark: false).rgb, dark: leadMix(isDark: true).rgb)
  }

  func leadMix(isDark: Bool) -> Mix {
    let part = isDark ? Tint.Part.text2.dark : Tint.Part.text2.light
    let share = most(isDark ? 0.34 : 0.15, isDark: isDark, words: part)
    return Mix(isDark ? dark : light).over(Self.ground(isDark), share)
  }

  /// The largest share up to `wanted` on which words of so much ink still have 4.5 to 1.
  private func most(_ wanted: Double, isDark: Bool, words: Double) -> Double {
    let ink = Mix(isDark ? Tint.inkDark : Tint.inkLight)
    var share = wanted
    while share > 0.05 {
      let ground = Mix(isDark ? dark : light).over(Self.ground(isDark), share)
      if ink.over(ground, words).contrast(ground) >= Self.readable { return share }
      share -= 0.01
    }
    return share
  }

  /// A little over 4.5, for a screen rounds.
  private static let readable = 4.55

  /// The lighter of the grounds in the dark, on which bright words have the least contrast.
  static func ground(_ isDark: Bool) -> Mix { Mix(isDark ? Tint.Pair.raised.dark : 0xFFFFFF) }

  /// Any other block of a day, solid too.
  public static let block = Compat.colour(
    light: blockMix(isDark: false).rgb, dark: blockMix(isDark: true).rgb)

  static func blockMix(isDark: Bool) -> Mix {
    Mix(isDark ? Tint.inkDark : Tint.inkLight)
      .over(Mix(isDark ? Tint.Pair.canvas.dark : Tint.Pair.canvas.light), isDark ? 0.18 : 0.07)
  }
}

extension EnvironmentValues {
  /// The bot whose screen this is. Every block reads its colour and its face here, and nowhere else.
  @Entry public var kitBot = BotFace.app
}
