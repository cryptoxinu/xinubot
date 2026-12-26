import SwiftUI
import XinuCompat

/// What the talk on a Mac has to know besides the gestures of a finger. No view is drawn from it, so it may change with
/// every frame. On a phone it says nothing.
@MainActor final class MacEnd {
  private var room: CGFloat = 0
  private var length: CGFloat = 0
  private var changed = ContinuousClock.now
  private var pulls: [ContinuousClock.Instant] = []
  private var glide: ContinuousClock.Instant?
  private var grown: ContinuousClock.Instant?

  /// The bar at the side and the keys scroll without a gesture. A move right after a change of size is the system's own.
  func isOwnMove(_ old: CGFloat, _ new: CGFloat, room: CGFloat, length: CGFloat) -> Bool {
    // Not the sizes of the last call of the view: a change in between may have been left out.
    let onlyMoved = self.room == room && self.length == length
    if !onlyMoved { changed = .now }
    (self.room, self.length) = (room, length)
    guard !Compat.isPhone, onlyMoved, old != new, !isGliding, !isGrowing else { return false }
    return new > old || ContinuousClock.now - changed > .milliseconds(300)
  }

  /// The system moves a text off its end once or twice. Whoever does it again and again within a second is the owner.
  func isPulledAway() -> Bool {
    guard !isGrowing else { return false }
    let now = ContinuousClock.now
    pulls = pulls.filter { now - $0 < .seconds(1) } + [now]
    return pulls.count > 3
  }

  /// The owner asked for the end, and the text is on its way there.
  func reachesFor() {
    glide = .now
    pulls = []
  }

  /// The owner made the letters larger or smaller. Every row then gets a new height, and the system moves the text off
  /// its end more often than otherwise.
  func grows() {
    grown = .now
    pulls = []
  }

  private var isGrowing: Bool { grown.map { ContinuousClock.now - $0 < .seconds(1) } ?? false }

  var isGliding: Bool { glide.map { ContinuousClock.now - $0 < .milliseconds(600) } ?? false }
}
