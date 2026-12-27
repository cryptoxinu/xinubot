import Foundation
import XinuKit
import XinuProtocol

/// What the page of a tracker draws, worked out beside the main actor: thousands of rows must not hold up a finger.
struct TrackerShown: Sendable {
  /// What it answers to.
  let choice: TrackerChoice
  /// So many rows fit, and so many of them are in the view.
  var count = 0
  var drawn = 0
  var view: KitView?
  var kinds: [TrackerCopy.Kind] = []
  var hasOutside = false
  var trips = Trips()

  struct Trips: Equatable, Sendable {
    /// The next one first.
    var ahead: [Trip] = []
    /// The latest first.
    var over: [Trip] = []
  }

  @concurrent nonisolated static func of(_ ask: Ask) async -> TrackerShown {
    let (copy, choice) = (ask.copy, ask.choice)
    if copy.head.slug == TripsSurface.tracker {
      let (ahead, over) = Trip.all(copy.rows, gaps: copy.head.gaps ?? [], now: ask.now)
      return TrackerShown(choice: choice, trips: Trips(ahead: ahead, over: over))
    }
    let rows = copy.shown(choice)
    let first = Array(rows.prefix(ask.most))
    return TrackerShown(
      choice: choice, count: rows.count, drawn: first.count,
      view: TrackerKit.view(copy, choice, first), kinds: copy.kinds,
      hasOutside: copy.hasOutside)
  }

  struct Ask: Sendable {
    let copy: TrackerCopy
    let choice: TrackerChoice
    /// More rows than these are not drawn yet.
    let most: Int
    let now: Date
  }
}
