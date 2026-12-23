import SwiftUI
import XinuCompat

/// Every size, colour and movement of both apps has its name here. Views use no literal of their own.
public enum Space {
  public static let hair: CGFloat = 2
  public static let xs: CGFloat = 4
  public static let s: CGFloat = 8
  public static let m: CGFloat = 12
  public static let l: CGFloat = 16
  public static let xl: CGFloat = 24
  public static let xxl: CGFloat = 40
}

public enum Corner {
  public static let small: CGFloat = 10
  public static let bubble: CGFloat = 20
  public static let card: CGFloat = 22
}

public enum Size {
  /// The smallest thing a finger hits.
  public static let touch: CGFloat = 44
  public static let faceSmall: CGFloat = 26
  public static let faceRow: CGFloat = 52
  public static let faceLarge: CGFloat = 88
  public static let dot: CGFloat = 10
  public static let line: CGFloat = 1
  /// The band that only the signing sheet has.
  public static let sealBand: CGFloat = 6
  /// Longer lines are hard to read on a wide window.
  public static let reading: CGFloat = 680
  public static let tableColumn: CGFloat = 220
  public static let tableRowsInThread = 6
}

public enum Tint {
  /// What can be tapped.
  public static let accent = Compat.colour(light: 0x0A5F69, dark: 0x5CC6CF)
  public static let bubble = Compat.colour(light: 0x0A5F69, dark: 0x14555D)
  public static let onBubble = Compat.colour(light: 0xFFFFFF, dark: 0xF2FBFB)
  public static let card = Compat.colour(light: 0xF4F5F6, dark: 0x1C1D1F)
  public static let well = Compat.colour(light: 0xE9EBED, dark: 0x2A2C2F)
  public static let hairline = Compat.colour(light: 0xDDE0E3, dark: 0x35383C)
  public static let good = Compat.colour(light: 0x23733B, dark: 0x6CD68A)
  public static let warn = Compat.colour(light: 0x945200, dark: 0xFFB454)
  public static let bad = Compat.colour(light: 0x9F1F18, dark: 0xFF8A80)
  /// Words of the second rank. The system's own grey is too pale for small text on a card.
  public static let quiet = Compat.colour(light: 0x5C6067, dark: 0xA6ABB3)

  /// Kept for the signing sheet. No card, bot or button has this colour, and a test looks for it.
  public static let seal = Compat.colour(light: sealLight, dark: sealDark)
  public static let sealPage = Compat.colour(light: 0xF6F2FE, dark: 0x17122A)
  public static let sealPaper = Compat.colour(light: 0xFFFFFF, dark: 0x241C40)
  public static let onSeal = Compat.colour(light: 0xFFFFFF, dark: 0x17122A)
  static let sealLight: UInt32 = 0x5B2DC4
  static let sealDark: UInt32 = 0xB79CFF
}

public enum Motion {
  public static let quick = Animation.snappy(duration: 0.22)
  public static let settle = Animation.smooth(duration: 0.35)

  /// Nil when the owner asked for less movement: the change then happens at once.
  public static func unless(_ reduced: Bool, _ animation: Animation = quick) -> Animation? {
    reduced ? nil : animation
  }
}

/// Symbols that only the app itself may show next to a decision.
public enum Mark {
  public static let seal = "checkmark.seal.fill"
}
