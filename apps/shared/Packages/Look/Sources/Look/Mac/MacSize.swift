import SwiftUI
import XinuCompat

/// The sizes that only the window of the Mac has.
extension Size {
  static let choice: CGFloat = 38

  public enum Mac {
    public static let window = CGSize(width: 1280, height: 800)
    public static let smallestWindow = CGSize(width: 900, height: 600)
    /// The row of the window's three buttons.
    public static let top: CGFloat = 52
    /// From the edge of the window to its header.
    public static let headerTop: CGFloat = 11
    /// Where a header begins when the three buttons of the window stand over it.
    public static let windowButtons: CGFloat = 90
    /// From the edge of the window to the title of a page that has none in its header.
    public static let pageTop: CGFloat = 64
    /// The widest that a page of cards or rows gets.
    static let page: CGFloat = 640
    /// From the header to the first line of a talk.
    public static let talkTop: CGFloat = 28
    public static let row: CGFloat = 52
    /// The narrowest that a talk may become before the sidebar gives way.
    public static let chat: CGFloat = 372
    /// The narrowest computer beside the talk.
    public static let computer: CGFloat = 360
    /// The narrowest page beside a list.
    public static let item: CGFloat = 400
    /// The avatar at the head of a panel, and the one while the owner has the computer.
    public static let panelAvatar: CGFloat = 30
    public static let takeOverAvatar: CGFloat = 22
    public static let needPill: CGFloat = 32
    public static let search: CGFloat = 32
    /// The card that points to a signed decision.
    public static let asking: CGFloat = 540
    public static let askingPicture: CGFloat = 224
    /// A task that reads as a note.
    public static let note: CGFloat = 520
    public static let threePills: CGFloat = 400
    public static let sentence: CGFloat = 42
    static let waitingDot: CGFloat = 6
    /// The widest that the words under a big avatar get.
    static let hero: CGFloat = 420
    static let itemTop: CGFloat = 34
    public static let sum: CGFloat = 82
    /// The black of taking over: above the picture, beside it, and the pill below it.
    static let fullTop: CGFloat = 70
    static let fullSide: CGFloat = 176
    static let fullFoot: CGFloat = 22
    static let fullPill: CGFloat = 40
    static let fullButton: CGFloat = 32
    /// The columns of a comparison after the first one: price, fees, total, seen.
    static let offerColumns: [CGFloat] = [88, 70, 150, 50]
    static let offerGap: CGFloat = 12
  }
}

/// How far the lines of a text stand apart on the Mac, as a share of the size of its letters. On the phone the system's
/// own distance is that of the design.
public enum Lines: CGFloat, Sendable {
  case talk = 1.467
  case page = 1.43
  case row = 1.36
  case second = 1.31
}

extension View {
  public func lines(_ lines: Lines) -> some View {
    lineHeight(Compat.isPhone ? nil : .multiple(factor: lines.rawValue))
  }
}

extension Letters {
  static let pinName = Font.system(size: 11.5).medium
  static let smallEmoji = Font.system(size: 20)
  /// The pick above a comparison.
  public static let pick = Font.system(size: 19).semibold
  /// The place under the question of the signing sheet.
  public static let place = Font.system(size: 17).semibold
  /// The name of an item beside its list.
  public static let item = Font.system(size: 26).semibold
}
