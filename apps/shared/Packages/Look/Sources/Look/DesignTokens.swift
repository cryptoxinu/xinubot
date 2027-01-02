import SwiftUI
import XinuCompat

/// Every size, letter, colour and movement of both apps has its name in this folder, and so have the views that give
/// them their shape. No view outside it has a literal of its own, and `LookTests` watches that.
public enum Space {
  public static var hair: CGFloat { Compat.grown(2) }
  public static var xs: CGFloat { Compat.grown(4) }
  public static var tight: CGFloat { Compat.grown(6) }
  public static var s: CGFloat { Compat.grown(8) }
  public static var ten: CGFloat { Compat.grown(10) }
  public static var m: CGFloat { Compat.grown(12) }
  public static var card: CGFloat { Compat.grown(14) }
  public static var l: CGFloat { Compat.grown(16) }
  /// Between two things of different senders.
  public static var turn: CGFloat { Compat.grown(Compat.isPhone ? 16 : 14) }
  /// Between two things of one sender.
  public static var sender: CGFloat { Compat.grown(Compat.isPhone ? 8 : 3) }
  public static var page: CGFloat { Compat.grown(20) }
  public static var xl: CGFloat { Compat.grown(24) }
  public static var composer: CGFloat { Compat.grown(26) }
  public static var xxl: CGFloat { Compat.grown(40) }
  /// Beside the buttons of the first screen.
  public static var welcome: CGFloat { Compat.grown(34) }
  public static var bubbleSide: CGFloat { Compat.grown(Compat.isPhone ? 16 : 14) }
  /// One more than the design names, for the system sets a line without the space that a browser puts around it.
  public static var bubbleEdge: CGFloat { Compat.grown(Compat.isPhone ? 10 : 9) }
  /// The Mac sets the space between lines below each of them, so its letters start lower.
  public static var bubbleTop: CGFloat { Compat.isPhone ? bubbleEdge : Compat.grown(10) }
  public static var bubbleFoot: CGFloat { Compat.isPhone ? bubbleEdge : Compat.grown(6) }
  /// Between two paragraphs of one bubble.
  public static var paragraph: CGFloat { Compat.grown(7) }
  /// From the edge of the phone to a bubble.
  public static var chatSide: CGFloat { Compat.grown(12) }
}

public enum Corner {
  public static var bubble: CGFloat { Compat.grown(19) }
  public static var card: CGFloat { Compat.grown(22) }
  public static var tile: CGFloat { Compat.grown(11) }
  public static var tileSmall: CGFloat { Compat.grown(9) }
  public static var face: CGFloat { Compat.grown(12) }
  public static var screen: CGFloat { Compat.grown(14) }
  public static var menu: CGFloat { Compat.grown(18) }
  public static var warning: CGFloat { Compat.grown(18) }
  public static var sheet: CGFloat { Compat.grown(38) }
  public static var panel: CGFloat { Compat.grown(16) }
  public static var macSheet: CGFloat { Compat.grown(28) }
  public static var macRow: CGFloat { Compat.grown(12) }
  public static var key: CGFloat { Compat.grown(7) }
  public static var siteIcon: CGFloat { Compat.grown(5) }
  public static var fileKind: CGFloat { Compat.grown(8) }
  public static var saved: CGFloat { Compat.grown(8) }
  public static var shapeCell: CGFloat { Compat.grown(20) }
  public static var pinned: CGFloat { Compat.grown(22) }
  public static var held: CGFloat { Compat.grown(24) }
}

public enum Size {
  /// The smallest thing a finger hits, and the smallest for a pointer.
  public static let touch: CGFloat = 44
  public static var pointer: CGFloat { Compat.grown(24) }
  public static var target: CGFloat { Compat.isPhone ? touch : pointer }

  public enum Avatar {
    public static var inline: CGFloat { Compat.grown(20) }
    /// Before a word in a sentence.
    public static var sentence: CGFloat { Compat.grown(24) }
    public static var header: CGFloat { Compat.grown(28) }
    public static var inbox: CGFloat { Compat.grown(32) }
    /// In a notification. The system draws it, so it does not grow.
    public static let notice: CGFloat = 38
    public static var headerLive: CGFloat { Compat.grown(36) }
    /// In a list that is not about bots.
    public static var list: CGFloat { Compat.grown(40) }
    public static var row: CGFloat { Compat.grown(48) }
    public static var sheet: CGFloat { Compat.grown(52) }
    public static var pin: CGFloat { Compat.grown(72) }
    public static var page: CGFloat { Compat.grown(96) }
    public static var maker: CGFloat { Compat.grown(184) }
    public static var macHeader: CGFloat { Compat.grown(20) }
    public static var macRow: CGFloat { Compat.grown(36) }
    public static var macPin: CGFloat { Compat.grown(52) }
  }

  /// The owner's devices.
  public enum House {
    public static var disc: CGFloat { Compat.grown(40) }
    public static var stripDisc: CGFloat { Compat.grown(44) }
    public static var sheetDisc: CGFloat { Compat.grown(96) }
    public static var tile: CGFloat { Compat.grown(76) }
    public static var dot: CGFloat { Compat.grown(8) }
    /// The bar of a level, and a colour to pick.
    public static var level: CGSize {
      CGSize(
        width: Compat.grown(Compat.isPhone ? 128 : 96),
        height: Compat.grown(Compat.isPhone ? 264 : 160))
    }
    public static var swatch: CGFloat { Compat.grown(Compat.isPhone ? 40 : 28) }
    public static var step: CGFloat { Compat.grown(Compat.isPhone ? 52 : 40) }
    /// A held thing under its tile, in the window of the Mac.
    public static var held: CGFloat { Compat.grown(232) }
    /// Tiles across. The window of the Mac has fewer rather than narrower ones.
    public static let across = Compat.isPhone ? 2 : 4
    public static var leastTile: CGFloat { Compat.grown(200) }
    public static var gap: CGFloat { Compat.grown(Compat.isPhone ? 8 : 10) }
    /// From the edge of the page to its tiles.
    public static var side: CGFloat { Compat.grown(Compat.isPhone ? 16 : 40) }
  }

  /// The chat on a wide window, and its cards.
  public static var column: CGFloat { Compat.grown(760) }
  public static var macCard: CGFloat { Compat.grown(460) }
  public static var sidebar: CGFloat { Compat.grown(280) }
  public static var panel: CGFloat { Compat.grown(452) }
  public static var panelWide: CGFloat { Compat.grown(600) }
  /// The narrowest that a page beside the talk can be laid out for.
  public static var panelLeast: CGFloat { Compat.grown(520) }
  public static var macSheet: CGFloat { Compat.grown(560) }
  public static var list: CGFloat { Compat.grown(372) }

  public static var pillSmall: CGFloat { Compat.grown(Compat.isPhone ? 32 : 28) }
  public static var pill: CGFloat { Compat.grown(Compat.isPhone ? 36 : 32) }
  public static var pillLarge: CGFloat { Compat.grown(Compat.isPhone ? 52 : 44) }
  /// The round buttons and the name on glass.
  public static var header: CGFloat { Compat.grown(Compat.isPhone ? 44 : 30) }
  public static var headerLive: CGFloat { Compat.grown(52) }
  /// The same at the largest text sizes.
  public static var headerLargest: CGFloat { Compat.grown(56) }
  public static var field: CGFloat { Compat.grown(Compat.isPhone ? 44 : 36) }
  public static var fieldLargest: CGFloat { Compat.grown(64) }
  public static var fieldButton: CGFloat { Compat.grown(Compat.isPhone ? 34 : 28) }
  public static var fieldButtonLargest: CGFloat { Compat.grown(48) }
  public static let fieldLines = 6
  /// What the system keeps at the bottom is higher than this only when the keyboard is there.
  public static let keyboard: CGFloat = 80
  public static var needPill: CGFloat { Compat.grown(52) }
  public static var banner: CGFloat { Compat.grown(36) }
  /// Between the island and the edge of the header, below the safe area of the system.
  public static var headerTop: CGFloat { Compat.grown(2) }
  /// From the bar of a chat to the first line in it.
  public static var headerFade: CGFloat { Compat.grown(17) }

  /// An empty page stands higher than its middle by half of this.
  public static var emptyLift: CGFloat { Compat.grown(240) }
  /// The same when something else stands at the foot of the page.
  public static var emptyLiftOverMore: CGFloat { Compat.grown(72) }

  /// How much of the width a bubble takes at most.
  public static let bubbleShare: CGFloat = 0.85
  public static let ownerShare: CGFloat = 0.71
  public static var linkCard: CGFloat { Compat.grown(Compat.isPhone ? 222 : 232) }
  /// The largest letters need more of the narrowest phone.
  public static var linkCardLargest: CGFloat { Compat.grown(288) }
  public static var linkIcon: CGFloat { Compat.grown(18) }
  public static var linkPicture: CGFloat { Compat.grown(Compat.isPhone ? 118 : 88) }
  public static var document: CGFloat { Compat.grown(300) }
  public static var paper: CGFloat { Compat.grown(196) }
  /// The tallest picture in a talk, and the usual width of one.
  public static var picture: CGFloat { Compat.grown(260) }
  public static var pictureWidth: CGFloat { Compat.grown(232) }
  /// Several pictures beside each other in a talk.
  public static var strip: CGFloat { Compat.grown(150) }
  /// A file that waits in the composer, and the mark that takes it away.
  public static var attached: CGFloat { Compat.grown(64) }
  public static var attachedWide: CGFloat { Compat.grown(164) }
  public static var removeMark: CGFloat { Compat.grown(20) }
  public static var removeMarkLargest: CGFloat { Compat.grown(28) }
  /// What a finger hits of the mark. It leaves the middle of the tile free, where a tap means the file itself.
  public static var removeTouch: CGFloat { attached / 2 }

  public static var rosterRow: CGFloat { Compat.grown(68) }
  public static var row: CGFloat { Compat.grown(60) }
  public static var pageCard: CGFloat { Compat.grown(108) }
  public static var tile: CGFloat { Compat.grown(40) }
  public static var tileSmall: CGFloat { Compat.grown(32) }
  public static var key: CGFloat { Compat.grown(26) }
  public static var mark: CGFloat { Compat.grown(22) }
  public static var saved: CGFloat { Compat.grown(24) }
  public static var emptyRing: CGFloat { Compat.grown(9) }
  public static var factLabel: CGFloat { Compat.grown(74) }
  public static var voicePlay: CGFloat { Compat.grown(30) }
  public static var shapeCell: CGFloat { Compat.grown(64) }
  public static var shapeAvatar: CGFloat { Compat.grown(44) }
  public static var colourDot: CGFloat { Compat.grown(36) }
  public static let line: CGFloat = 0.5
  /// The stroke beside a quotation.
  public static var quote: CGFloat { Compat.grown(3) }
  public static var bar: CGFloat { Compat.grown(4) }
  public static var tableColumn: CGFloat { Compat.grown(220) }
  public static let tableRowsInThread = 6
}

/// The curves of the design, each with its length.
public enum Motion {
  /// A pressed pill or row.
  public static let press = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.1)
  /// A picked cell, a changed word.
  public static let quick = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.15)
  /// A pose, a bubble that arrives.
  public static let move = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.2)
  /// The header growing its line, a card opening, a row leaving.
  public static let settle = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.3)
  public static let sheet = Animation.timingCurve(0.32, 0.72, 0, 1, duration: 0.5)
  /// The movement of the system's own keyboard, for what goes up together with it.
  public static let keyboard = Animation.interpolatingSpring(
    mass: 3, stiffness: 1000, damping: 500)
  /// A reaction landing. The only one that goes past its end.
  public static let pop = Animation.timingCurve(0.1, 1.25, 0, 1, duration: 0.3)

  /// Nil when the owner asked for less movement: the change then happens at once.
  public static func unless(_ reduced: Bool, _ animation: Animation = quick) -> Animation? {
    reduced ? nil : animation
  }

  /// The same, for what is no view and cannot ask its environment.
  @MainActor public static func calm(_ animation: Animation) -> Animation? {
    unless(Compat.reducesMotion, animation)
  }

  /// How far a bubble rises when it arrives.
  public static let rise: CGFloat = 8
}

extension AnyTransition {
  /// A bubble or a card that comes into the talk: it rises a little and appears.
  @MainActor public static func arriving(_ reduced: Bool) -> AnyTransition {
    reduced
      ? .opacity
      : .asymmetric(
        insertion: .offset(y: Motion.rise).combined(with: .opacity), removal: .opacity)
  }
}

/// How much of a thing is seen.
public enum Fade {
  /// A message that has not left yet. Its words still have 4.5 to 1 on the page.
  public static let waiting = 0.62
  public static let changedLine = 0.1
  /// How far a number that must stay on one line may shrink.
  public static let shrink = 0.5
  /// The same for a name at the largest text sizes, where it is still larger than the usual text.
  public static let shrinkName = 0.35
  public static let pressed = 0.7
  /// The dark ground of a button that is switched off, and a row of the Mac that is. The words on them have 4.5 to 1.
  public static let disabled = 0.62
  /// The symbol of a thing that does not answer. Its words stay as they are.
  public static let silent = 0.4
}
