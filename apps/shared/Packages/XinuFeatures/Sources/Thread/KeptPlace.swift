import CoreGraphics
import XinuCompat
import XinuProtocol

/// Keeps what is on screen where it is while older messages come in above it, also in the middle of a scroll. The
/// system's own anchor waits until the scroll is over, and by then the owner has lost the line.
///
/// Rows that were never drawn have a guessed height, so the lengths alone put the talk a little off. Where a row that is
/// being read lies in the end says by how much.
struct KeptPlace {
  private var oldest: MessageId?
  /// How far the scroll still has to move to make up for the rows above.
  private(set) var owed: CGFloat = 0
  private var paid: CGFloat = 0
  /// A row that was in view before the older ones came.
  private var anchor: Row?
  /// How far the scroll has moved for the page, initially estimated from the lengths.
  private var guess: CGFloat = 0
  private var isRight = true
  /// While the Mac lays out the page, another measurement can replace the last correction.
  private var macCorrection: CGFloat?
  /// A correction that a talk which still coasts may not have taken yet.
  private var asked: CGFloat = 0

  struct Row: Equatable {
    let id: String
    /// From the start of the rows to this one.
    let at: CGFloat
  }

  struct Look: Equatable {
    /// From the start of the rows to the top of what is on screen, and the length of all.
    let y: CGFloat
    let length: CGFloat
    var topInset: CGFloat = 0

    var atTop: Bool { y <= -topInset }
  }

  /// Where the scroll should move to now, when it should. `isRunning`: a finger moves the talk, or it still coasts from
  /// that. `inView` gives a row that was in view at the old look.
  mutating func move(
    _ old: Look, _ new: Look, oldest first: MessageId?, isAtEnd: Bool, isRunning: Bool = false,
    inView: () -> Row? = { nil }
  ) -> CGFloat? {
    let step = new.y - old.y
    let waited = owed > 0
    let onMac = !Compat.isPhone && !isRunning
    // Home wins even between asking for the page move and hearing that it landed.
    if onMac, first == oldest, !old.atTop, new.atTop, step < 0 {
      self = KeptPlace()
      oldest = first
      return nil
    }
    // The talk takes it in a step of its own, or not at all and coasts on.
    if step != 0, abs(step - asked) < 1 { asked = 0 }
    if owed > 0, step > owed / 2 {
      // The scroll view may have landed either side of the point it was sent to.
      if onMac { guess += step - owed }
      (paid, owed) = (owed, 0)
    } else if onMac, waited, step > 0 {
      // A partial move toward the target reduces what is still owed.
      owed -= step
    } else if isRunning, paid > 0, step < -paid / 2 {
      // The scroll that was running put the old place back.
      (owed, paid) = (paid, 0)
      isRight = false
    } else if onMac, let macCorrection, macCorrection != 0, abs(step - macCorrection) < 1 {
      // This was our own move. Keep measuring from the same line.
      guess += step
      self.macCorrection = 0
    } else if !waited, abs(step) >= 1 {
      // The talk went on, and the row was not there to ask. A correction would only come as a jump now.
      isRight = true
      macCorrection = nil
    }
    // Nothing runs that could put it back. Whoever goes far up from here means it.
    if !isRunning { paid = 0 }
    if first != oldest {
      if oldest != nil, !isAtEnd {
        let more = max(0, (new.length - new.y) - (old.length - old.y))
        // While the scroll still owes a move, the row that was read lies far below what is in view.
        if !waited, owed == 0 {
          (anchor, guess) = (inView(), 0)
          macCorrection = onMac ? 0 : nil
        }
        owed += more
        // A step down in the same layout already made up for part of the page.
        guess += more + (onMac ? max(0, step) : 0)
        isRight = false
      }
      oldest = first
    }
    // A scroll that is running may swallow the move, so it is asked for until it is seen.
    if owed > 0 { return new.y + owed }
    return asked == 0 ? nil : new.y + asked
  }

  /// How much further the scroll has to move, now that the older rows are drawn and the row that is being read lies here.
  /// A talk that lies still always takes it. One that coasts is asked until it has.
  mutating func correct(_ now: Row, isCoasting: Bool = false) -> CGFloat? {
    guard owed == 0, let row, row.id == now.id else { return nil }
    let off = asked + now.at - row.at - guess
    if let macCorrection, !isCoasting {
      guard abs(off - macCorrection) >= 1 else { return nil }
      self.macCorrection = off
      return off
    }
    isRight = true
    asked = isCoasting && abs(off) >= 1 ? off : 0
    return abs(off) < 1 ? nil : off
  }

  /// A later change of the window or its letters is no part of this page.
  mutating func finishLayout() {
    guard macCorrection != nil, owed == 0 else { return }
    macCorrection = nil
    isRight = true
  }

  /// Which row still has to report its position.
  var row: Row? { isRight ? nil : anchor }

  /// The talk coasts no longer. At rest it takes what it had not taken; a finger that caught it is left alone.
  mutating func endCoasting(atRest: Bool) -> CGFloat? {
    defer { asked = 0 }
    return atRest && asked != 0 ? asked : nil
  }
}
