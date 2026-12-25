import SwiftUI
import XinuCompat

/// Fonts by what they say. Every one is a style of the system, so it grows with the text size.
public enum Letters {
  /// The name of the app on the first screen, a new bot's name.
  public static let hero = Compat.letters(.largeTitle, phone: 34, mac: 34).semibold
  /// A page's title, a sheet's question.
  public static let title = Compat.letters(.title, phone: 28, mac: 24).semibold
  public static let heading = Compat.letters(.title2, phone: 22, mac: 22).semibold
  /// The question of a card that waits for a signature.
  public static let question = Compat.letters(.title3, phone: 20, mac: 18).semibold
  /// The place on a sheet, a thing that needs the owner. `medium` in a sentence with pills.
  public static let lead = Compat.letters(.title3, phone: 19, mac: 18).semibold
  /// A task that reads as a note, and the words of the big pill.
  public static let note = Compat.letters(.body, phone: 17, mac: 15)
  /// Nothing in a talk names this one: it is set once, around all of it.
  public static let message = Compat.letters(.callout, phone: 16, mac: 15)
  public static let row = Compat.letters(.callout, phone: 16, mac: 14).medium
  /// The line of a row, facts on a sheet, the words of a pill.
  public static let second = Compat.letters(.subheadline, phone: 15, mac: 13)
  /// Lines in small cards and tables.
  public static let detail = Compat.letters(.subheadline, phone: 14, mac: 13)
  public static let small = Compat.letters(.footnote, phone: 13, mac: 12)
  public static let caption = Compat.letters(.caption, phone: 12, mac: 11)
  /// A tag, the letter of a choice.
  public static let tiny = caption.semibold
  /// The pairing number.
  public static let digits = Compat.letters(.largeTitle, phone: 54, mac: 54).semibold
    .monospacedDigit()
  /// Read letter by letter.
  public static let address = Compat.letters(.title3, phone: 19, mac: 19).monospaced().weight(
    .semibold)
  /// A value of the vault while it is shown.
  public static let secret = Compat.letters(.title, phone: 28, mac: 24).monospaced().weight(.medium)
  public static let code = Compat.letters(.subheadline, phone: 14, mac: 13).monospaced()
  public static let codeSmall = small.monospaced()

  /// Symbols: in a round button, in a tile, beside a word, at the end of a row.
  public static let headerSymbol = Compat.letters(.body, phone: 18, mac: 14)
  public static let tileSymbol = Compat.letters(.body, phone: 18, mac: 16)
  public static let fieldSymbol = Compat.letters(.callout, phone: 15, mac: 13).medium
  public static let wordSymbol = Compat.letters(.footnote, phone: 14, mac: 12)
  /// The kind of a device: in its tile, in the strip on Home and on its sheet.
  public static let kindSymbol = Compat.letters(.title3, phone: 19, mac: 18)
  public static let stripSymbol = Compat.letters(.title3, phone: 20, mac: 18)
  public static let sheetSymbol = Compat.letters(.largeTitle, phone: 40, mac: 40)
  /// The name under a disc of the strip.
  public static let stripName = Compat.letters(.caption, phone: 11.5, mac: 11).medium
  /// The temperature that is set.
  public static let degrees = Compat.letters(.largeTitle, phone: 64, mac: 48).semibold
    .monospacedDigit()
  public static let chevron = Compat.letters(.footnote, phone: 12, mac: 10).semibold
  public static let emoji = Compat.letters(.title, phone: 30, mac: 26)
  public static let fileKind = Compat.letters(.caption2, phone: 8.5, mac: 8.5).weight(.bold)
  public static let siteLetter = Compat.letters(.caption2, phone: 10, mac: 10).weight(.bold)
  public static let faceLetter = Compat.letters(.title3, phone: 20, mac: 16).semibold
  public static let faceLetterPage = Compat.letters(.largeTitle, phone: 32, mac: 32).semibold
  public static let faceLetterSmall = Compat.letters(.subheadline, phone: 15, mac: 15).semibold
}

extension Font {
  public var medium: Font { weight(.medium) }
  public var semibold: Font { weight(.semibold) }
}

/// The two largest sizes stand a little closer than the system sets them, the pairing number wider.
public enum Tracking {
  public static let title: CGFloat = -0.4
  public static let digits: CGFloat = 3
}

extension View {
  public func titleLetters() -> some View { font(Letters.title).tracking(Tracking.title) }
  public func heroLetters() -> some View { font(Letters.hero).tracking(Tracking.title) }
}
