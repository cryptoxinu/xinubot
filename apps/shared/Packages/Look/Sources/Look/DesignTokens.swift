import SwiftUI
import XinuCompat

/// Every size, letter, colour and movement of both apps has its name in this folder, and so have the views that give
/// them their shape. No view outside it has a literal of its own, and `LookTests` watches that.
public enum Space {
  public static let hair: CGFloat = 2
  public static let xs: CGFloat = 4
  public static let tight: CGFloat = 6
  public static let s: CGFloat = 8
  public static let ten: CGFloat = 10
  public static let m: CGFloat = 12
  public static let card: CGFloat = 14
  public static let l: CGFloat = 16
  /// Between two things of different senders.
  public static let turn: CGFloat = Compat.isPhone ? 16 : 14
  /// Between two things of one sender.
  public static let sender: CGFloat = Compat.isPhone ? 8 : 3
  public static let page: CGFloat = 20
  public static let xl: CGFloat = 24
  public static let composer: CGFloat = 26
  public static let xxl: CGFloat = 40
  /// Beside the buttons of the first screen.
  public static let welcome: CGFloat = 34
  public static let bubbleSide: CGFloat = Compat.isPhone ? 16 : 14
  /// One more than the design names, for the system sets a line without the space that a browser puts around it.
  public static let bubbleEdge: CGFloat = Compat.isPhone ? 10 : 9
  /// Between two paragraphs of one bubble.
  public static let paragraph: CGFloat = 7
  /// From the edge of the phone to a bubble.
  public static let chatSide: CGFloat = 12
}

public enum Corner {
  public static let bubble: CGFloat = 19
  public static let card: CGFloat = 22
  public static let tile: CGFloat = 11
  public static let tileSmall: CGFloat = 9
  public static let face: CGFloat = 12
  public static let screen: CGFloat = 14
  public static let menu: CGFloat = 18
  public static let warning: CGFloat = 18
  public static let sheet: CGFloat = 38
  public static let panel: CGFloat = 16
  public static let macSheet: CGFloat = 28
  public static let macRow: CGFloat = 12
  public static let key: CGFloat = 7
  public static let siteIcon: CGFloat = 5
  public static let fileKind: CGFloat = 8
  public static let shapeCell: CGFloat = 20
  public static let pinned: CGFloat = 22
  public static let held: CGFloat = 24
}

public enum Size {
  /// The smallest thing a finger hits, and the smallest for a pointer.
  public static let touch: CGFloat = 44
  public static let pointer: CGFloat = 24
  public static let target: CGFloat = Compat.isPhone ? touch : pointer
  /// The lowest line that a word to tap has.
  static let wordLine: CGFloat = 15

  public enum Avatar {
    public static let inline: CGFloat = 20
    /// Before a word in a sentence.
    public static let sentence: CGFloat = 24
    public static let header: CGFloat = 28
    public static let inbox: CGFloat = 32
    public static let headerLive: CGFloat = 36
    /// In a list that is not about bots.
    public static let list: CGFloat = 40
    public static let row: CGFloat = 48
    public static let sheet: CGFloat = 52
    public static let pin: CGFloat = 72
    public static let page: CGFloat = 96
    public static let maker: CGFloat = 184
    public static let macHeader: CGFloat = 20
    public static let macRow: CGFloat = 36
    public static let macPin: CGFloat = 52
  }

  /// The owner's devices.
  public enum House {
    public static let disc: CGFloat = 40
    public static let stripDisc: CGFloat = 44
    public static let sheetDisc: CGFloat = 96
    public static let tile: CGFloat = 76
    public static let dot: CGFloat = 8
    /// The bar of a level, and a colour to pick.
    public static let level = CGSize(
      width: Compat.isPhone ? 128 : 96, height: Compat.isPhone ? 264 : 160)
    public static let swatch: CGFloat = Compat.isPhone ? 40 : 28
    public static let step: CGFloat = Compat.isPhone ? 52 : 40
    /// A held thing under its tile, in the window of the Mac.
    public static let held: CGFloat = 232
    /// Tiles across. The window of the Mac has fewer rather than narrower ones.
    public static let across = Compat.isPhone ? 2 : 4
    public static let leastTile: CGFloat = 200
    public static let gap: CGFloat = Compat.isPhone ? 8 : 10
    /// From the edge of the page to its tiles.
    public static let side: CGFloat = Compat.isPhone ? 16 : 40
  }

  /// The chat on a wide window, and its cards.
  public static let column: CGFloat = 760
  public static let macCard: CGFloat = 460
  public static let sidebar: CGFloat = 280
  public static let panel: CGFloat = 452
  public static let panelWide: CGFloat = 600
  public static let macSheet: CGFloat = 560
  public static let list: CGFloat = 372

  public static let pillSmall: CGFloat = Compat.isPhone ? 32 : 28
  public static let pill: CGFloat = Compat.isPhone ? 36 : 32
  public static let pillLarge: CGFloat = Compat.isPhone ? 52 : 44
  /// The round buttons and the name on glass.
  public static let header: CGFloat = Compat.isPhone ? 44 : 30
  public static let headerLive: CGFloat = 52
  /// The same at the largest text sizes.
  public static let headerLargest: CGFloat = 56
  public static let field: CGFloat = Compat.isPhone ? 44 : 36
  public static let fieldLargest: CGFloat = 64
  public static let fieldButton: CGFloat = Compat.isPhone ? 34 : 28
  public static let fieldButtonLargest: CGFloat = 48
  public static let fieldLines = 6
  /// What the system keeps at the bottom is higher than this only when the keyboard is there.
  public static let keyboard: CGFloat = 80
  public static let needPill: CGFloat = 52
  public static let banner: CGFloat = 36
  /// Between the island and the edge of the header, below the safe area of the system.
  public static let headerTop: CGFloat = 2
  /// From the bar of a chat to the first line in it.
  public static let headerFade: CGFloat = 17

  /// An empty page stands higher than its middle by half of this.
  public static let emptyLift: CGFloat = 240
  /// The same when something else stands at the foot of the page.
  public static let emptyLiftOverMore: CGFloat = 72

  /// How much of the width a bubble takes at most.
  public static let bubbleShare: CGFloat = 0.85
  public static let ownerShare: CGFloat = 0.71
  public static let linkCard: CGFloat = 222
  public static let linkPicture: CGFloat = 118
  public static let document: CGFloat = 300
  public static let paper: CGFloat = 196
  /// The tallest picture in a talk, and the usual width of one.
  public static let picture: CGFloat = 260
  public static let pictureWidth: CGFloat = 232
  /// Several pictures beside each other in a talk.
  public static let strip: CGFloat = 150
  /// A file that waits in the composer, and the mark that takes it away.
  public static let attached: CGFloat = 64
  public static let attachedWide: CGFloat = 164
  public static let removeMark: CGFloat = 20
  public static let removeMarkLargest: CGFloat = 28
  /// What a finger hits of the mark. It leaves the middle of the tile free, where a tap means the file itself.
  public static let removeTouch: CGFloat = attached / 2

  public static let rosterRow: CGFloat = 68
  public static let row: CGFloat = 60
  public static let pageCard: CGFloat = 108
  public static let tile: CGFloat = 40
  public static let tileSmall: CGFloat = 32
  public static let key: CGFloat = 26
  public static let mark: CGFloat = 22
  public static let emptyRing: CGFloat = 9
  public static let factLabel: CGFloat = 74
  public static let voicePlay: CGFloat = 30
  public static let shapeCell: CGFloat = 64
  public static let shapeAvatar: CGFloat = 44
  public static let colourDot: CGFloat = 36
  public static let line: CGFloat = 0.5
  /// The stroke beside a quotation.
  public static let quote: CGFloat = 3
  public static let bar: CGFloat = 4
  public static let tableColumn: CGFloat = 220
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
  public static let disabled = 0.4
  /// The symbol of a thing that does not answer. Its words stay as they are.
  public static let silent = 0.4
}
