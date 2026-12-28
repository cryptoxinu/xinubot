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

  /// A step can be undone. Separately, a request can arrive after another one has landed.
  private var stepStarts: Set<CGFloat> = []
  private enum Request { case page, row }
  private var outstanding: [CGFloat: Request] = [:]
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
    let landing = isRunning && step != 0 ? takeRequest(at: new.y) : nil
    let correction = onMac ? (macCorrection ?? 0) : (rowTarget ?? old.y) - old.y
    let correcting = Self.isCorrectionStep(step, toward: correction)
    let retry =
      isRunning && step < 0 && new.y < pageTarget && landing != .row
      && (landing == .page || stepStarts.contains { abs($0 - new.y) < 1 })
    if !isRunning {
      forgetPage()
    } else if !waiting && !retry && step != 0 && !correcting && landing == nil {
      // Once the reader coasts on, even crossing an old page position is ordinary motion.
      stepStarts.removeAll()
      outstanding = rowTarget == nil ? [:] : outstanding.filter { $0.value == .row }
    }
    if waiting && !retry {
      if step > 0, isRunning { stepStarts.insert(old.y) }
      if step < 0, landing == nil {
        // Carry the destination with the reader before adding any page in this same report.
        stepStarts.removeAll()
        pageTarget += step
        anchorTop -= step
      }
    }

    if inserted {
      let continuing = waiting || retry || landing != nil || correction != 0
      let fromPage = waiting || retry || (landing == .page && rowTarget == nil)
      let previous = fromPage ? pageTarget : old.y + correction
      if !continuing {
        anchor = inView()
        let start = onMac ? min(old.y, new.y) : new.y
        anchorTop = (anchor?.at ?? 0) - start
      } else if !waiting, !retry, landing == nil, step < 0, !correcting {
        anchorTop -= step
      }
      pageTarget = max(new.y, previous + (new.length - old.length))
      rowTarget = nil
      macCorrection = onMac ? 0 : nil
      isRight = false
      return request(.page, at: pageTarget > new.y ? pageTarget : nil, isRunning: isRunning)
    }
    if retry {
      // Ask for the page again, but its measured destination can still arrive first.
      isRight = false
      return request(.page, at: pageTarget, isRunning: isRunning)
    }
    if waiting {
      if let rowTarget,
        Self.isCorrectionStep(new.y - pageTarget, toward: rowTarget - pageTarget)
      {
        // Measure again from the actual landing, on either side of the page estimate.
        pageTarget = new.y
        self.rowTarget = nil
      } else if pageTarget - new.y < 1 {
        if !onMac && landing == nil {
          anchorTop -= new.y - pageTarget
          if new.y - pageTarget >= 1 { forgetPage() }
        }
        // The revised request may still arrive before the row reports its position.
        if landing != .page || new.y < pageTarget { pageTarget = new.y }
        rowTarget = nil
      }
      return request(.page, at: pageTarget > new.y ? pageTarget : nil, isRunning: isRunning)
    }

    if landing != .page, step != 0 || outstanding.isEmpty { pageTarget = new.y }
    if correcting {
      let remaining = abs(correction - step) < 1 ? 0 : correction - step
      if onMac {
        macCorrection = remaining
      } else if remaining == 0 {
        rowTarget = nil
      }
      return request(.row, at: remaining == 0 ? nil : new.y + remaining, isRunning: isRunning)
    }
    if landing != nil {
      // Keep the correction on its way or ask the same row to measure from this landing.
      if rowTarget == nil { isRight = false }
      return request(.row, at: rowTarget, isRunning: isRunning)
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
    return request(.row, at: rowTarget, isRunning: isRunning)
  }

  private static func isCorrectionStep(_ step: CGFloat, toward correction: CGFloat) -> Bool {
    step * correction > 0 && abs(step) < abs(correction) + 1
  }

  private mutating func request(_ kind: Request, at y: CGFloat?, isRunning: Bool) -> CGFloat? {
    if isRunning, let y { outstanding[y] = kind }
    return y
  }

  private mutating func takeRequest(at y: CGFloat) -> Request? {
    if let exact = outstanding.removeValue(forKey: y) { return exact }
    guard let target = outstanding.keys.min(by: { abs($0 - y) < abs($1 - y) }),
      abs(target - y) < 1
    else { return nil }
    return outstanding.removeValue(forKey: target)
  }

  private mutating func forgetPage() {
    stepStarts.removeAll()
    outstanding.removeAll()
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
    if let rowTarget { outstanding[rowTarget] = .row }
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
    defer { forgetPage() }
    guard owed == 0 else { return nil }
    defer { rowTarget = nil }
    // The phase may be ahead of the geometry that last reported progress.
    let y = offset.map { $0 - last.topInset } ?? last.y
    if y != last.y, takeRequest(at: y) != nil {
      let remaining = (rowTarget ?? pageTarget) - y
      return abs(remaining) < 1 ? nil : remaining
    }
    guard let rowTarget else { return nil }
    let correction = rowTarget - last.y
    let step = y - last.y
    guard Self.isCorrectionStep(step, toward: correction) else { return correction }
    return abs(correction - step) < 1 ? nil : correction - step
  }
}
