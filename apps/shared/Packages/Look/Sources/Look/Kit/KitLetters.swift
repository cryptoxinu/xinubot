import SwiftUI
import XinuCompat

/// Letters of a screen that a bot composed. Each has the height of its line, so that a number, its label and its note
/// stand as close as the design has them at every text size.
public struct KitLetters: Sendable {
  let font: Font
  /// For words of two sizes on one line, whose height the larger one sets.
  public var face: Font { font }
  /// The height of a line as a share of the letters.
  let line: CGFloat
  var tracking: CGFloat = 0

  private static func make(
    _ style: Font.TextStyle, _ phone: (CGFloat, CGFloat), mac: (CGFloat, CGFloat)? = nil,
    tracking: CGFloat = 0, _ change: (Font) -> Font = { $0 }
  ) -> KitLetters {
    let mac = mac ?? phone
    let used = Compat.isPhone ? phone : mac
    return KitLetters(
      font: change(Compat.letters(style, phone: phone.0, mac: mac.0)), line: used.1 / used.0,
      tracking: tracking)
  }

  public static let title = make(.callout, (16, 21)) { $0.semibold }
  public static let text = make(.subheadline, (15, 21), mac: (14, 20))
  public static let small = make(.footnote, (13, 18))
  public static let smallNumbers = make(.footnote, (13, 18)) { $0.monospacedDigit() }

  public static let value = make(.title2, (22, 28), tracking: -0.2) {
    $0.semibold.monospacedDigit()
  }
  public static let lead = make(.largeTitle, (34, 40), tracking: -0.6) {
    $0.semibold.monospacedDigit()
  }
  /// A lead that is only a count.
  public static let count = make(.largeTitle, (54, 58), tracking: -1.5) {
    $0.semibold.monospacedDigit()
  }
  public static let leadUnit = make(.body, (17, 40)) { $0.medium }
  public static let leadNote = make(.subheadline, (15, 20)).numbers

  /// Under a count, which has no label of its own.
  public static let countNote = make(.subheadline, (15, 20), tracking: -0.4) {
    $0.semibold.monospacedDigit()
  }

  /// A question over its answers, larger than they are.
  public static let question = make(.title3, (20, 26), mac: (18, 24)) { $0.semibold }

  public static let heading = make(.subheadline, (15, 20), mac: (14, 20)) { $0.semibold }
  public static let word = make(.subheadline, (15, 20), mac: (14, 20)) { $0.medium }
  public static let rowTitle = make(.callout, (16, 21), mac: (14, 20)) { $0.medium }
  public static let rowTitleDone = make(.callout, (16, 21), mac: (14, 20))
  public static let rowEnd = make(.subheadline, (15, 20)) { $0.semibold.monospacedDigit() }
  public static let rowEndNote = make(.footnote, (13, 17)) { $0.monospacedDigit() }
  public static let rowTime = make(.subheadline, (15, 20)) { $0.monospacedDigit() }
  public static let more = make(.footnote, (13, 18)) { $0.medium }
  /// Up to four letters on a pale square.
  public static let letters = make(.caption2, (11, 14), tracking: 0.3) { $0.semibold }
  public static let letter = make(.footnote, (14, 18)) { $0.semibold }

  public static let axis = make(.caption, (12, 16)) { $0.monospacedDigit() }
  public static let readValue = make(.footnote, (13, 16)) { $0.semibold.monospacedDigit() }

  public static let event = make(.callout, (16, 22), mac: (14, 20)) { $0.medium }
  public static let eventDone = make(.callout, (16, 22), mac: (14, 20))
  public static let eventTime = make(.footnote, (13, 22)) { $0.monospacedDigit() }

  /// How one gets from an event to the next.
  public static let leg = make(.footnote, (13, 22))
  /// The heading of a group inside a table.
  public static let groupTitle = make(.footnote, (14, 18)) { $0.semibold }

  public static let dayName = make(.caption, (12, 16))
  public static let dayNumber = make(.body, (17, 21)) { $0.medium.monospacedDigit() }
  public static let cell = make(.footnote, (13, 18)) { $0.monospacedDigit() }
  public static let cellToday = make(.footnote, (13, 18)) { $0.semibold.monospacedDigit() }
  public static let block = make(.subheadline, (15, 20)) { $0.medium }
  /// In a block that is as short as its half hour.
  public static let blockTight = make(.caption, (12, 15)) { $0.medium }

  public static let chip = make(.subheadline, (15, 20), mac: (13, 18)) { $0.medium }
  public static let control = make(.subheadline, (15, 20)) { $0.medium }
  public static let controlValue = make(.subheadline, (15, 20)) { $0.monospacedDigit() }
  public static let controlNumber = make(.subheadline, (15, 20)) { $0.medium.monospacedDigit() }
  /// Words with pills between them.
  public static let sentence = make(.body, (17, 22)) { $0.medium }
  public static let tab = make(.body, (17, 22)) { $0.semibold }

  public static let columnTitle = make(.caption, (12, 18))
  public static let cellTitle = make(.footnote, (14, 19)) { $0.medium }
  public static let cellNumber = make(.footnote, (13, 18)) { $0.monospacedDigit() }
  public static let cellNote = make(.caption, (12, 16))
  public static let cellTotal = make(.footnote, (14, 19)) { $0.semibold.monospacedDigit() }
  public static let tag = make(.caption, (12, 14)) { $0.semibold }
  public static let caption = make(.caption, (12, 16)) { $0.medium }

  private var numbers: KitLetters {
    KitLetters(font: font.monospacedDigit(), line: line, tracking: tracking)
  }
}

extension View {
  public func letters(_ letters: KitLetters) -> some View {
    font(letters.font).tracking(letters.tracking)
      .lineHeight(.multiple(factor: letters.line))
  }
}

/// The symbols of a screen that a bot composed.
public enum KitSymbol {
  public static let check = Compat.letters(.caption, phone: 11, mac: 11).weight(.bold)
  public static let checkSmall = Compat.letters(.caption2, phone: 9, mac: 9).weight(.heavy)
  public static let word = Compat.letters(.footnote, phone: 13, mac: 12).medium
  public static let chevron = Compat.letters(.caption2, phone: 11, mac: 10).semibold
  public static let warning = Compat.letters(.footnote, phone: 15, mac: 15).medium
  public static let step = Compat.letters(.footnote, phone: 13, mac: 13).semibold
  public static let chip = Compat.letters(.footnote, phone: 13, mac: 11).semibold
  public static let answer = Compat.letters(.callout, phone: 16, mac: 14).semibold
  public static let play = Compat.letters(.body, phone: 17, mac: 17)
  public static let small = Compat.letters(.caption, phone: 12, mac: 12)
  public static let emoji = Compat.letters(.title, phone: 26, mac: 26)
}
