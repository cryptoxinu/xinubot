import SwiftUI
import XinuCompat

/// The sizes that only the window of the Mac has.
extension Size {
  static var choice: CGFloat { Compat.grown(38) }

  public enum Mac {
    public static let window = CGSize(width: 1280, height: 800)
    public static let smallestWindow = CGSize(width: 900, height: 600)
    /// The sheet with the things of the house that are connected.
    public static let connected = CGSize(width: 520, height: 440)
    /// The sheet that says what Today may read. It grows with what is in it.
    public static var dayChoices: CGSize {
      CGSize(width: Compat.grown(440), height: Compat.grown(470))
    }
    /// The window with the keys of the app.
    public static var keys: CGSize {
      CGSize(width: Compat.grown(460), height: Compat.grown(560))
    }
    /// What opens under the item in the menu bar, and the most that its list takes.
    public static var menuPanel: CGFloat { Compat.grown(340) }
    public static var menuList: CGFloat { Compat.grown(320) }
    /// The quick question, and the most that its answer takes.
    public static var quick: CGFloat { Compat.grown(600) }
    public static var quickAnswer: CGFloat { Compat.grown(400) }
    /// A talk or "Needs you" in a window of its own.
    public static let ownWindow = CGSize(width: 560, height: 640)
    public static let smallestOwnWindow = CGSize(width: 420, height: 360)
    /// A page that a bot made and the owner kept, in a window of its own.
    public static let keptWindow = CGSize(width: 480, height: 540)
    public static let smallestKeptWindow = CGSize(width: 480, height: 260)
    /// The row of the window's three buttons.
    public static var top: CGFloat { Compat.grown(52) }
    /// What the window's three buttons need for themselves. They never grow.
    public static let buttonsRow: CGFloat = 52
    /// From the edge of the window to its header.
    public static let headerTop: CGFloat = 11
    /// Where a header begins when the three buttons of the window stand over it.
    public static let windowButtons: CGFloat = 90
    /// From the edge of the window to the title of a page that has none in its header.
    public static var pageTop: CGFloat { Compat.grown(64) }
    /// The widest that a page of cards or rows gets.
    static var page: CGFloat { Compat.grown(640) }
    /// From the header to the first line of a talk.
    public static var talkTop: CGFloat { Compat.grown(28) }
    public static var row: CGFloat { Compat.grown(52) }
    /// The narrowest that a talk may become before the sidebar gives way.
    public static var chat: CGFloat { Compat.grown(372) }
    /// The narrowest computer beside the talk.
    public static var computer: CGFloat { Compat.grown(360) }
    /// The code that a phone scans from this screen.
    public static var code: CGFloat { Compat.grown(300) }
    /// The narrowest page beside a list.
    public static var item: CGFloat { Compat.grown(400) }
    /// The avatar at the head of a panel, and the one while the owner has the computer.
    public static var panelAvatar: CGFloat { Compat.grown(30) }
    public static var takeOverAvatar: CGFloat { Compat.grown(22) }
    public static var needPill: CGFloat { Compat.grown(32) }
    public static var search: CGFloat { Compat.grown(32) }
    /// The card that points to a signed decision.
    public static var asking: CGFloat { Compat.grown(540) }
    public static var askingPicture: CGFloat { Compat.grown(224) }
    /// A task that reads as a note.
    public static var note: CGFloat { Compat.grown(520) }
    public static var threePills: CGFloat { Compat.grown(400) }
    public static var sentence: CGFloat { Compat.grown(42) }
    static var waitingDot: CGFloat { Compat.grown(6) }
    /// The widest that the words under a big avatar get.
    public static var hero: CGFloat { Compat.grown(420) }
    static var itemTop: CGFloat { Compat.grown(34) }
    public static var sum: CGFloat { Compat.grown(82) }
    /// The black of taking over: above the picture, beside it, and below what stands under it.
    static var fullTop: CGFloat { Compat.grown(70) }
    static var fullSide: CGFloat { Compat.grown(176) }
    static var fullFoot: CGFloat { Compat.grown(22) }
    static var fullButton: CGFloat { Compat.grown(32) }
    /// The columns of a comparison after the first one: price, fees, total, seen.
    static var offerColumns: [CGFloat] { [88, 70, 150, 50].map(Compat.grown) }
    static var offerGap: CGFloat { Compat.grown(12) }
    /// Below this the sums of an offer stand under each other.
    static var offerTable: CGFloat { Compat.grown(460) }
    /// The least for the words beside the face of a card.
    public static var besideCard: CGFloat { Compat.grown(200) }
    /// The least of a step beside a name that is worth showing.
    static var step: CGFloat { Compat.grown(60) }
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
  static var pinName: Font { .system(size: Compat.grown(11.5)).medium }
  static var smallEmoji: Font { .system(size: Compat.grown(20)) }
  /// The pick above a comparison.
  public static var pick: Font { .system(size: Compat.grown(19)).semibold }
  /// The name of an item beside its list.
  public static var item: Font { .system(size: Compat.grown(26)).semibold }
}
