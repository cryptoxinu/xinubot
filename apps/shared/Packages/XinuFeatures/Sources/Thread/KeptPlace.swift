import CoreGraphics
import XinuProtocol

/// Keeps what is on screen where it is while older messages come in above it, also in the middle of a scroll. The
/// system's own anchor waits until the scroll is over, and by then the owner has lost the line.
struct KeptPlace {
  private var oldest: MessageId?
  /// How far the scroll still has to move to make up for the rows above.
  private(set) var owed: CGFloat = 0
  private var paid: CGFloat = 0

  struct Look: Equatable {
    /// From the start of the rows to the top of what is on screen, and the length of all.
    let y: CGFloat
    let length: CGFloat
  }

  /// Where the scroll should move to now, when it should.
  mutating func move(
    _ old: Look, _ new: Look, oldest first: MessageId?, isAtEnd: Bool
  ) -> CGFloat? {
    let step = new.y - old.y
    if owed > 0, step > owed / 2 {
      (paid, owed) = (owed, 0)
    } else if paid > 0, step < -paid / 2 {
      // The scroll that was running put the old place back.
      (owed, paid) = (paid, 0)
    }
    if first != oldest {
      if oldest != nil, !isAtEnd {
        owed += max(0, (new.length - new.y) - (old.length - old.y))
      }
      oldest = first
    }
    // A scroll that is running may swallow the move, so it is asked for until it is seen.
    return owed > 0 ? new.y + owed : nil
  }
}
