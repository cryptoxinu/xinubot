import SwiftUI

/// Whether the end of a talk stays in view while the talk grows. Only the owner's own finger, or a jump of the system
/// to the top, ends that.
struct KeptEnd: Equatable {
  private(set) var follows: Bool
  /// The app moves the talk to its end. What comes in meanwhile puts the end further down, which nobody asked for.
  private var isOnTheWay = false

  /// `follows`: not for whoever comes back to an older row.
  init(follows: Bool = true) { self.follows = follows }

  /// The app begins to move to the end.
  mutating func go() { (follows, isOnTheWay) = (true, true) }

  /// The owner moved the talk.
  mutating func moved(isAtEnd: Bool) { (follows, isOnTheWay) = (isAtEnd, false) }

  /// Whether the talk has to move on, for the end is not where it was when the move began.
  mutating func rests(isAtEnd: Bool) -> Bool {
    defer { isOnTheWay = false }
    if isOnTheWay { return !isAtEnd }
    follows = isAtEnd
    return false
  }
}
