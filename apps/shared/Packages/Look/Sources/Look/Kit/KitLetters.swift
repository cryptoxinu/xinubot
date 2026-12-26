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

  public static var title: KitLetters {
    make(.callout, (16, 21)) { $0.semibold }
  }
  public static var text: KitLetters {
    make(.subheadline, (15, 21), mac: (14, 20))
  }
  public static var small: KitLetters {
    make(.footnote, (13, 18))
  }
  public static var smallNumbers: KitLetters {
    make(.footnote, (13, 18)) { $0.monospacedDigit() }
  }

  public static var value: KitLetters {
    make(.title2, (22, 28), tracking: -0.2) {
      $0.semibold.monospacedDigit()
    }
  }
  public static var lead: KitLetters {
    make(.largeTitle, (34, 40), tracking: -0.6) {
      $0.semibold.monospacedDigit()
    }
  }
  /// A lead that is only a count.
  public static var count: KitLetters {
    make(.largeTitle, (54, 58), tracking: -1.5) {
      $0.semibold.monospacedDigit()
    }
  }
  public static var leadUnit: KitLetters {
    make(.body, (17, 40)) { $0.medium }
  }
  public static var leadNote: KitLetters {
    make(.subheadline, (15, 20)).numbers
  }

  /// Under a count, which has no label of its own.
  public static var countNote: KitLetters {
    make(.subheadline, (15, 20), tracking: -0.4) {
      $0.semibold.monospacedDigit()
    }
  }

  /// A question over its answers, larger than they are.
  public static var question: KitLetters {
    make(.title3, (20, 26), mac: (18, 24)) { $0.semibold }
  }

  public static var heading: KitLetters {
    make(.subheadline, (15, 20), mac: (14, 20)) { $0.semibold }
  }
  public static var word: KitLetters {
    make(.subheadline, (15, 20), mac: (14, 20)) { $0.medium }
  }
  public static var rowTitle: KitLetters {
    make(.callout, (16, 21), mac: (14, 20)) { $0.medium }
  }
  public static var rowTitleDone: KitLetters {
    make(.callout, (16, 21), mac: (14, 20))
  }
  public static var rowEnd: KitLetters {
    make(.subheadline, (15, 20)) { $0.semibold.monospacedDigit() }
  }
  public static var rowEndNote: KitLetters {
    make(.footnote, (13, 17)) { $0.monospacedDigit() }
  }
  public static var rowTime: KitLetters {
    make(.subheadline, (15, 20)) { $0.monospacedDigit() }
  }
  public static var more: KitLetters {
    make(.footnote, (13, 18)) { $0.medium }
  }
  /// Up to four letters on a pale square.
  public static var letters: KitLetters {
    make(.caption2, (11, 14), tracking: 0.3) { $0.semibold }
  }
  public static var letter: KitLetters {
    make(.footnote, (14, 18)) { $0.semibold }
  }

  public static var axis: KitLetters {
    make(.caption, (12, 16)) { $0.monospacedDigit() }
  }
  public static var readValue: KitLetters {
    make(.footnote, (13, 16)) { $0.semibold.monospacedDigit() }
  }

  public static var event: KitLetters {
    make(.callout, (16, 22), mac: (14, 20)) { $0.medium }
  }
  public static var eventDone: KitLetters {
    make(.callout, (16, 22), mac: (14, 20))
  }
  public static var eventTime: KitLetters {
    make(.footnote, (13, 22)) { $0.monospacedDigit() }
  }

  /// How one gets from an event to the next.
  public static var leg: KitLetters {
    make(.footnote, (13, 22))
  }
  /// The heading of a group inside a table.
  public static var groupTitle: KitLetters {
    make(.footnote, (14, 18)) { $0.semibold }
  }

  public static var dayName: KitLetters {
    make(.caption, (12, 16))
  }
  public static var dayNumber: KitLetters {
    make(.body, (17, 21)) { $0.medium.monospacedDigit() }
  }
  public static var cell: KitLetters {
    make(.footnote, (13, 18)) { $0.monospacedDigit() }
  }
  public static var cellToday: KitLetters {
    make(.footnote, (13, 18)) { $0.semibold.monospacedDigit() }
  }
  public static var block: KitLetters {
    make(.subheadline, (15, 20)) { $0.medium }
  }
  /// In a block that is as short as its half hour.
  public static var blockTight: KitLetters {
    make(.caption, (12, 15)) { $0.medium }
  }

  public static var chip: KitLetters {
    make(.subheadline, (15, 20), mac: (13, 18)) { $0.medium }
  }
  public static var control: KitLetters {
    make(.subheadline, (15, 20)) { $0.medium }
  }
  public static var controlValue: KitLetters {
    make(.subheadline, (15, 20)) { $0.monospacedDigit() }
  }
  public static var controlNumber: KitLetters {
    make(.subheadline, (15, 20)) { $0.medium.monospacedDigit() }
  }
  /// Words with pills between them.
  public static var sentence: KitLetters {
    make(.body, (17, 22)) { $0.medium }
  }
  public static var tab: KitLetters {
    make(.body, (17, 22)) { $0.semibold }
  }

  public static var columnTitle: KitLetters {
    make(.caption, (12, 18))
  }
  public static var cellTitle: KitLetters {
    make(.footnote, (14, 19)) { $0.medium }
  }
  public static var cellNumber: KitLetters {
    make(.footnote, (13, 18)) { $0.monospacedDigit() }
  }
  public static var cellNote: KitLetters {
    make(.caption, (12, 16))
  }
  public static var cellTotal: KitLetters {
    make(.footnote, (14, 19)) { $0.semibold.monospacedDigit() }
  }
  public static var tag: KitLetters {
    make(.caption, (12, 14)) { $0.semibold }
  }
  public static var caption: KitLetters {
    make(.caption, (12, 16)) { $0.medium }
  }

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
  public static var check: Font { Compat.letters(.caption, phone: 11, mac: 11).weight(.bold) }
  public static var checkSmall: Font { Compat.letters(.caption2, phone: 9, mac: 9).weight(.heavy) }
  public static var word: Font { Compat.letters(.footnote, phone: 13, mac: 12).medium }
  public static var chevron: Font { Compat.letters(.caption2, phone: 11, mac: 10).semibold }
  public static var warning: Font { Compat.letters(.footnote, phone: 15, mac: 15).medium }
  public static var step: Font { Compat.letters(.footnote, phone: 13, mac: 13).semibold }
  public static var chip: Font { Compat.letters(.footnote, phone: 13, mac: 11).semibold }
  public static var answer: Font { Compat.letters(.callout, phone: 16, mac: 14).semibold }
  public static var play: Font { Compat.letters(.body, phone: 17, mac: 17) }
  public static var small: Font { Compat.letters(.caption, phone: 12, mac: 12) }
  public static var emoji: Font { Compat.letters(.title, phone: 26, mac: 26) }
}
