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
  /// A page and its measured correction can both be in flight. Each names a destination
  /// in the same coordinates as the last geometry, even when the other one lands first.
  private var last = Look(y: 0, length: 0)
  private var pageTarget: CGFloat = 0
  private var rowTarget: CGFloat?
  var owed: CGFloat { max(0, pageTarget - last.y) }

  /// Coasting can leave a step behind while an earlier page request is still on its way.
  private var stepStarts: Set<CGFloat> = []
  private var earlierTargets: Set<CGFloat> = []
  /// Only the reader's own motion changes where this row should lie on screen.
  private var anchor: Row?
  private var anchorTop: CGFloat = 0
  private var isRight = true
  /// While the Mac lays out the page, another measurement can replace the last correction.
  private var macCorrection: CGFloat?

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
    let waiting = owed > 0
    defer { last = new }
    let retry = isRunning && step < 0 && new.y < pageTarget && isPageStop(new.y)
    let correction = onMac ? (macCorrection ?? 0) : (rowTarget ?? old.y) - old.y
    let correcting = Self.isCorrectionStep(step, toward: correction)
    if !isRunning || (!waiting && !retry && step != 0 && !correcting) {
      forgetPage()
    }
    if waiting && !retry {
      if step > 0, isRunning { stepStarts.insert(old.y) }
      if step < 0 {
        // Keep the old request in case it arrives late. Carry the destination with the
        // reader before adding any page that came with this same geometry report.
        if isRunning { earlierTargets.insert(pageTarget) }
        stepStarts.removeAll()
        pageTarget += step
        anchorTop -= step
      }
    }

    if inserted {
      let continuing = waiting || retry || correction != 0
      let previous = waiting || retry ? pageTarget : old.y + correction
      if !continuing {
        anchor = inView()
        let start = onMac ? min(old.y, new.y) : new.y
        anchorTop = (anchor?.at ?? 0) - start
      } else if !waiting, !retry, step < 0, !correcting {
        anchorTop -= step
      }
      if isRunning && continuing { earlierTargets.insert(previous) }
      pageTarget = max(new.y, previous + (new.length - old.length))
      rowTarget = nil
      macCorrection = onMac ? 0 : nil
      isRight = false
      return pageTarget > new.y ? pageTarget : nil
    }
    if retry {
      // Ask for the page again, but its measured destination can still arrive first.
      isRight = false
      return pageTarget
    }
    if waiting {
      if let rowTarget,
        Self.isCorrectionStep(new.y - pageTarget, toward: rowTarget - pageTarget)
      {
        // Measure again from the actual landing, on either side of the page estimate.
        pageTarget = new.y
        self.rowTarget = nil
      } else if pageTarget - new.y < 1 {
        if !onMac { anchorTop -= new.y - pageTarget }
        pageTarget = new.y
        rowTarget = nil
      }
      return pageTarget > new.y ? pageTarget : nil
    }

    pageTarget = new.y
    if correcting {
      let remaining = abs(correction - step) < 1 ? 0 : correction - step
      if onMac {
        macCorrection = remaining
      } else if remaining == 0 {
        rowTarget = nil
      }
      return remaining == 0 ? nil : new.y + remaining
    }
    if abs(step) >= 1 {
      // The talk went on, and the row was not there to ask. A correction would only come as a jump now.
      isRight = true
      macCorrection = nil
    }
    if let rowTarget {
      anchorTop -= step
      self.rowTarget = rowTarget + step
    }
    return rowTarget
  }

  private static func isCorrectionStep(_ step: CGFloat, toward correction: CGFloat) -> Bool {
    step * correction > 0 && abs(step) < abs(correction) + 1
  }

  private mutating func forgetPage() {
    stepStarts.removeAll()
    earlierTargets.removeAll()
  }

  /// Only a return to a position from this page move is evidence of an undo.
  /// Once the reader coasts on, even crossing the same position later is ordinary motion.
  private func isPageStop(_ y: CGFloat) -> Bool {
    stepStarts.contains(where: { abs($0 - y) < 1 })
      || earlierTargets.contains(where: { abs($0 - y) < 1 })
  }

  /// How much further the scroll has to move, now that the older rows are drawn and the row that is being read lies here.
  /// A talk that lies still always takes it. One that coasts is asked until it has.
  mutating func correct(_ now: Row, isCoasting: Bool = false) -> CGFloat? {
    guard owed == 0, let row, row.id == now.id else { return nil }
    let off = now.at - anchorTop - last.y
    if let macCorrection, !isCoasting {
      guard abs(off - macCorrection) >= 1 else { return nil }
      self.macCorrection = off
      return off
    }
    isRight = true
    rowTarget = isCoasting && abs(off) >= 1 ? last.y + off : nil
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
  mutating func endCoasting(atRest: Bool, offset: CGFloat? = nil) -> CGFloat? {
    guard atRest else {
      cancel(oldest: oldest)
      return nil
    }
    forgetPage()
    guard owed == 0, let rowTarget else { return nil }
    self.rowTarget = nil
    let correction = rowTarget - last.y
    // The phase may be ahead of the geometry that last reported progress.
    let step = offset.map { $0 - (last.y + last.topInset) } ?? 0
    guard Self.isCorrectionStep(step, toward: correction) else { return correction }
    return abs(correction - step) < 1 ? nil : correction - step
  }
}
