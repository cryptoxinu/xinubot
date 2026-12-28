import CoreGraphics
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
  private(set) var row: Row?
  /// How far that row went down since, by the lengths.
  private var guess: CGFloat = 0
  private var isRight = true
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
  }

  /// Where the scroll should move to now, when it should. `isRunning`: a finger moves the talk, or it still coasts from
  /// that. `inView` gives a row that was in view at the old look.
  mutating func move(
    _ old: Look, _ new: Look, oldest first: MessageId?, isAtEnd: Bool, isRunning: Bool = false,
    inView: () -> Row? = { nil }
  ) -> CGFloat? {
    let step = new.y - old.y
    let waited = owed > 0
    // The talk takes it in a step of its own, or not at all and coasts on.
    if step != 0, abs(step - asked) < 1 { asked = 0 }
    if owed > 0, step > owed / 2 {
      (paid, owed) = (owed, 0)
    } else if isRunning, paid > 0, step < -paid / 2 {
      // The scroll that was running put the old place back.
      (owed, paid) = (paid, 0)
      isRight = false
    } else if !waited, abs(step) >= 1 {
      // The talk went on, and the row was not there to ask. A correction would only come as a jump now.
      isRight = true
    }
    // Nothing runs that could put it back. Whoever goes far up from here means it.
    if !isRunning { paid = 0 }
    if first != oldest {
      if oldest != nil, !isAtEnd {
        let more = max(0, (new.length - new.y) - (old.length - old.y))
        // While the scroll still owes a move, the row that was read lies far below what is in view.
        if !waited, owed == 0 { (row, guess) = (inView(), 0) }
        owed += more
        guess += more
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
    guard owed == 0, !isRight, let row, row.id == now.id else { return nil }
    isRight = true
    let off = asked + now.at - row.at - guess
    asked = isCoasting && abs(off) >= 1 ? off : 0
    return abs(off) < 1 ? nil : off
  }

  /// The talk coasts no longer. At rest it takes what it had not taken; a finger that caught it is left alone.
  mutating func endCoasting(atRest: Bool) -> CGFloat? {
    defer { asked = 0 }
    return atRest && asked != 0 ? asked : nil
  }
}
