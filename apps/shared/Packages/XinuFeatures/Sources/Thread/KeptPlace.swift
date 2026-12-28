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

  /// A touch or an animated jump holds the talk. After a touch it may still be running.
  /// `inView` gives a row that was in view at the old look.
  mutating func move(
    _ old: Look, _ new: Look, oldest first: MessageId?, isAtEnd: Bool, isRunning: Bool = false,
    isHeld: Bool = false, inView: () -> Row? = { nil }
  ) -> CGFloat? {
    let step = new.y - old.y
    let onMac = !Compat.isPhone && !isRunning
    // Remember even a page that came in during a touch or a jump, so it cannot replay at rest.
    if isHeld || (onMac && !old.atTop && new.atTop && step < 0) {
      cancel(oldest: first)
      return nil
    }
    let inserted = oldest != nil && first != oldest && !isAtEnd
    oldest = first
    let waited = owed > 0
    if step != 0, abs(step - asked) < 1 { asked = 0 }
    // A step reported with the second page pays part of the first, even while coasting.
    // Count it against the combined target before deciding whether the first move landed.
    if inserted, onMac || waited {
      let correction = macCorrection ?? 0
      if !waited, correction == 0 { (anchor, guess) = (inView(), 0) }
      let target = old.y + owed + correction + (new.length - old.length)
      let remaining = max(0, target - new.y)
      // Scrolling up belongs to the reader unless we asked for an upward correction.
      let taken = correction < 0 ? step : max(0, step)
      guess += taken + remaining - owed
      owed = remaining
      macCorrection = onMac ? 0 : nil
      isRight = false
      paid = isRunning ? paid + min(max(0, step), max(0, target - old.y)) : 0
      return owed > 0 ? new.y + owed : nil
    }
    if waited, step > 0 {
      // Either platform may report an earlier destination on its way to the current one.
      if isRunning { paid += min(step, owed) }
      if owed - step >= 1 {
        owed -= step
      } else {
        // Include Mac overshoot, but leave the motion of a coasting scroll alone.
        if onMac { guess += step - owed }
        owed = 0
      }
    } else if isRunning, paid > 0, step < -paid / 2 {
      // A scroll that puts a move back may undo only one of several steps.
      let undone = min(-step, paid)
      owed += undone
      paid -= undone
      isRight = false
    } else if onMac, let macCorrection, step * macCorrection > 0,
      abs(step) < abs(macCorrection) + 1
    {
      // Only the part already taken counts against the next measurement of the same row.
      guess += step
      let remaining = macCorrection - step
      if abs(remaining) >= 1 {
        self.macCorrection = remaining
        return new.y + remaining
      }
      self.macCorrection = 0
    } else if !waited, abs(step) >= 1 {
      // The talk went on, and the row was not there to ask. A correction would only come as a jump now.
      isRight = true
      macCorrection = nil
    }
    // Nothing runs that could put it back. Whoever goes far up from here means it.
    if !isRunning { paid = 0 }
    if inserted {
      let more = max(0, (new.length - new.y) - (old.length - old.y))
      if owed == 0 {
        (anchor, guess) = (inView(), 0)
        macCorrection = nil
      }
      owed += more
      guess += more
      isRight = false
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

  private mutating func cancel(oldest first: MessageId?) {
    self = KeptPlace()
    oldest = first
  }

  /// The talk coasts no longer. At rest it takes what it had not taken; a finger that caught it is left alone.
  mutating func endCoasting(atRest: Bool) -> CGFloat? {
    guard atRest else {
      cancel(oldest: oldest)
      return nil
    }
    defer { asked = 0 }
    return asked != 0 ? asked : nil
  }
}
