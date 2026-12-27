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

  /// Where the scroll should move to now, when it should. `inView` gives a row that was in view at the old look.
  mutating func move(
    _ old: Look, _ new: Look, oldest first: MessageId?, isAtEnd: Bool, inView: () -> Row? = { nil }
  ) -> CGFloat? {
    let step = new.y - old.y
    let waited = owed > 0
    if owed > 0, step > owed / 2 {
      (paid, owed) = (owed, 0)
    } else if paid > 0, step < -paid / 2 {
      // The scroll that was running put the old place back.
      (owed, paid) = (paid, 0)
      isRight = false
    }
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
    return owed > 0 ? new.y + owed : nil
  }

  /// How much further the scroll has to move, now that the older rows are drawn and the row that is being read lies here.
  mutating func correct(_ now: Row) -> CGFloat? {
    guard owed == 0, !isRight, let row, row.id == now.id else { return nil }
    isRight = true
    let off = now.at - row.at - guess
    return abs(off) < 0.5 ? nil : off
  }
}
