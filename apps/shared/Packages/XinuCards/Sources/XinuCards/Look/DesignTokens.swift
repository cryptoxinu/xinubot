import SwiftUI
import XinuCompat

/// Every size, letter, colour and movement of both apps has its name here, and this folder holds the views that give
/// them their shape. No view outside it has a literal of its own, and `LookTests` watches that.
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
  /// The stroke beside a quotation.
  public static let quote: CGFloat = 3
  /// The tallest picture in a talk.
  public static let picture: CGFloat = 260
  /// The words of a button, by the place it stands in.
  public static let cardButton: CGFloat = 24
  public static let pageButton: CGFloat = 32
  /// Longer lines are hard to read on a wide window.
  public static let reading: CGFloat = 680
  public static let tableColumn: CGFloat = 220
  public static let tableRowsInThread = 6
}

/// Fonts by what they say. All of them grow with the text size of the system.
public enum Letters {
  /// Nothing in a talk names this one: it is set once, around all of it.
  public static let message = Font.body
  public static let lead = Font.body.weight(.medium)
  public static let text = Font.subheadline
  public static let notice = Font.subheadline.weight(.medium)
  public static let note = Font.footnote
  public static let label = Font.caption
  public static let badge = Font.caption.weight(.bold)

  public static let name = Font.subheadline.weight(.semibold)
  public static let strong = Font.headline
  public static let heading = Font.title3.bold()
  public static let page = Font.title2.bold()
  public static let hero = Font.largeTitle.bold()
  /// The titles of the signing sheet, which nothing else looks like.
  public static let seal = Font.system(.title, design: .serif).bold()
  public static let digits = Font.system(.largeTitle, design: .rounded).bold()

  public static let lineButton = Font.footnote.weight(.semibold)
  public static let cardButton = Font.subheadline.weight(.semibold)
  public static let pageButton = Font.body.weight(.semibold)

  public static let cell = Font.callout
  public static let columnTitle = Font.footnote.weight(.semibold)
  public static let code = Font.callout.monospaced()
  public static let codeSmall = Font.footnote.monospaced()
  public static let digest = Font.caption.monospaced()

  public static let smallSymbol = Font.caption2
  public static let symbol = Font.title3
  public static let fileSymbol = Font.title2
  public static let largeSymbol = Font.largeTitle
  /// The dots of a bot at work.
  public static let working = Font.title3.weight(.bold)
}

public enum Tint {
  /// Behind everything.
  public static let canvas = Compat.canvas
  /// What can be tapped.
  public static let accent = Compat.colour(light: 0x0A5F69, dark: 0x5CC6CF)
  public static let bubble = Compat.colour(light: 0x0A5F69, dark: 0x14555D)
  public static let onBubble = Compat.colour(light: 0xFFFFFF, dark: 0xF2FBFB)
  /// On the colour of a bot.
  public static let onFace = Color.white
  /// Where the picture of the camera will be.
  public static let camera = Color.black
  /// A button that has nothing to do yet.
  public static let idle = Color.secondary.opacity(0.4)
  /// Behind an act that only puts something aside.
  public static let aside = Color.gray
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

/// How much of a thing is seen.
public enum Fade {
  /// A message that has not left yet.
  public static let waiting = 0.6
  public static let changedLine = 0.1
  /// The fine lines of the signing band.
  public static let seal = 0.28
}

/// Symbols that only the app itself may show next to a decision.
public enum Mark {
  public static let seal = "checkmark.seal.fill"
}
