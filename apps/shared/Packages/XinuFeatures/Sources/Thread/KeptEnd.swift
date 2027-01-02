import SwiftUI

/// Whether the end of a talk stays in view while the talk grows. Only the owner's own finger, or a jump of the system
/// further up, ends that: to the top, or to a row that assistive technology went to.
struct KeptEnd: Equatable {
  private(set) var follows: Bool
  /// The app moves the talk to its end. What comes in meanwhile puts the end further down, which nobody asked for.
  private var isOnTheWay = false
  /// Where the talk lay when the movement began that goes on now, counted from its top.
  private var start: CGFloat?

  /// `follows`: not for whoever comes back to an older row.
  init(follows: Bool = true) { self.follows = follows }

  /// The app begins to move to the end.
  mutating func go() { (follows, isOnTheWay) = (true, true) }

  /// The owner moved the talk.
  mutating func moved(isAtEnd: Bool) { (follows, isOnTheWay) = (isAtEnd, false) }

  /// A movement begins, whoever makes it. `lastEnd` is where the talk lay when its end was last in view. A jump without
  /// a finger can be told of only when the talk has gone already, and then `y` is where it went.
  mutating func starts(at y: CGFloat, lastEnd: CGFloat?) { start = max(y, lastEnd ?? y) }

  /// Whether the talk has to move on, for the end is not where it was when the move began. A jump goes up. A talk that
  /// only grew below did not, and nobody has left its end.
  mutating func rests(isAtEnd: Bool, at y: CGFloat) -> Bool {
    defer { (isOnTheWay, start) = (false, nil) }
    let hasGoneUp = start.map { y < $0 - 1 } ?? true
    if isOnTheWay || follows && !hasGoneUp { return !isAtEnd }
    follows = isAtEnd
    return false
  }
}
