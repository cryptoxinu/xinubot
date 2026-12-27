import Foundation

/// The gaps that the rows alone show, by the rules of the daemon (`daemon/src/trackers/gaps.ts`): a night without a bed
/// or a seat, two things at one time, and a time that nobody has said. Whether a rental desk is still open when a flight
/// lands needs the names of towns, which only the daemon knows. The card of the trip says that.
enum TripHoles {
  /// Whoever arrives before this hour has still to sleep, and whoever travels until later has slept on the way.
  private static let morning = "05:00"
  private static let mostNights = 370

  static func of(_ parts: [TripPart]) -> [TripHole] {
    // Parts that belong to no journey have no nights between them.
    let isTrip = parts.contains { !$0.trip.allSatisfy(\.isWhitespace) }
    return (isTrip ? bedless(parts) + overlaps(parts) : []) + unsaid(parts)
  }

  private struct End {
    let time: PlaceTime
    let at: Date
    let isMove: Bool
  }

  /// The days on which the nights begin, from the arrival to the last day.
  private static func nights(_ parts: [TripPart]) -> [String] {
    let arrivals = parts.compactMap { part -> End? in
      guard let time = part.isMove ? part.end : part.start else { return nil }
      return End(
        time: time, at: part.isMove ? time.moment : part.begins ?? time.moment, isMove: part.isMove)
    }
    let departures = parts.compactMap { part -> End? in
      (part.isMove ? part.start : part.end).map {
        End(time: $0, at: $0.moment, isMove: part.isMove)
      }
    }
    guard let first = arrivals.min(by: { $0.at < $1.at }),
      let last = departures.max(by: { $0.at < $1.at }), last.at > first.at
    else { return [] }
    func day(_ end: End) -> String {
      end.isMove && end.time.hour < morning ? PlaceTime.day(end.time.day, plus: -1) : end.time.day
    }
    let from = day(first)
    let count = min(max(0, PlaceTime.days(from: from, to: day(last))), mostNights)
    return (0..<count).map { PlaceTime.day(from, plus: $0) }
  }

  private static func hasPlace(_ night: String, _ parts: [TripPart]) -> Bool {
    let next = PlaceTime.day(night, plus: 1)
    return parts.contains { part in
      guard let start = part.start else { return false }
      if part.kind == .hotel {
        // A stay that does not say when it ends covers its first night alone.
        guard let end = part.end else { return start.day == night }
        return start.day <= night && end.day > night
      }
      guard part.isMove, let end = part.end, start.day <= night else { return false }
      return end.day > next || (end.day == next && end.hour >= morning)
    }
  }

  private static func bedless(_ parts: [TripPart]) -> [TripHole] {
    var stretches: [[String]] = []
    for night in nights(parts) where !hasPlace(night, parts) {
      if let last = stretches.last?.last, PlaceTime.day(last, plus: 1) == night {
        stretches[stretches.count - 1].append(night)
      } else {
        stretches.append([night])
      }
    }
    return stretches.compactMap { nights in
      guard let first = nights.first, let last = nights.last else { return nil }
      let from = PlaceTime.words(ofDay: first)
      let to = PlaceTime.words(ofDay: PlaceTime.day(last, plus: 1))
      return TripHole(
        day: first,
        problem: nights.count == 1
          ? String(localized: "No place to sleep in the night from \(from) to \(to).")
          : String(
            localized: "No place to sleep for \(nights.count) nights, from \(from) to \(to)."))
    }
  }

  private static func overlaps(_ parts: [TripPart]) -> [TripHole] {
    let whole = parts.compactMap { part -> (part: TripPart, start: PlaceTime, end: PlaceTime)? in
      guard let start = part.start, let end = part.end else { return nil }
      return (part, start, end)
    }.sorted { $0.start.moment < $1.start.moment }
    return whole.enumerated().flatMap { place, a in
      whole.dropFirst(place + 1).compactMap { b -> TripHole? in
        if a.part.isMove, b.part.isMove, b.start.moment < a.end.moment {
          return TripHole(
            day: b.start.day,
            problem: String(
              localized: "\(b.part.name) leaves before \(a.part.name) has arrived."))
        }
        if a.part.kind == .hotel, b.part.kind == .hotel, b.start.day < a.end.day {
          return TripHole(
            day: b.start.day,
            problem: String(
              localized:
                "Two places to sleep in one night: \(a.part.name) and \(b.part.name)."))
        }
        return nil
      }
    }
  }

  private static func unsaid(_ parts: [TripPart]) -> [TripHole] {
    parts.flatMap { part -> [TripHole] in
      let (start, end): (String, String) =
        switch part.kind {
        case .flight:
          (String(localized: "when it leaves"), String(localized: "when it lands"))
        case .car:
          (String(localized: "when it is picked up"), String(localized: "when it goes back"))
        case .hotel:
          (String(localized: "the first night"), String(localized: "the day of leaving"))
        case .other: (String(localized: "when it begins"), String(localized: "when it ends"))
        }
      let open = (part.start == nil ? [start] : []) + (part.end == nil ? [end] : [])
      guard !open.isEmpty else { return [] }
      let what = open.joined(separator: String(localized: " and "))
      return [
        TripHole(
          day: (part.start ?? part.end)?.day,
          problem: String(localized: "\(part.name): nobody has said \(what)."))
      ]
    }
  }
}
