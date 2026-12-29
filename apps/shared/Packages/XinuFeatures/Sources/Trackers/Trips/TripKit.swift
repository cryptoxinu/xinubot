import Foundation
import XinuCards
import XinuKit
import XinuProtocol

/// A journey as a view of the kit: its parts on a rail, and below them what does not fit together.
enum TripKit {
  static let open = "open"

  static func view(_ trip: Trip) -> KitView {
    let events = trip.parts.map(event)
    let gaps = trip.gaps.enumerated().map { place, gap in
      ListRow(
        id: "g\(place)", title: TrackerWords.seen("\(gap.date): \(gap.problem)"),
        tag: tag(gap, of: trip), keep: true)
    }
    var blocks: [Block] = [.timeline(TimelineBlock(id: "parts", events: events))]
    if !gaps.isEmpty {
      blocks.append(
        .list(ListBlock(id: "gaps", title: String(localized: "Does not fit yet"), rows: gaps)))
    }
    return KitView(
      id: "vw_trip", rev: 1, title: TrackerWords.seen(trip.name), lead: "parts", blocks: blocks,
      actions: [
        Action(
          id: open, label: String(localized: "Details"), role: .soft, does: Does(step: open))
      ])
  }

  /// The Mac names the bookings in what it says of a gap, and such a name can be a word from outside.
  private static func tag(_ gap: TripGap, of trip: Trip) -> String? {
    trip.parts.lazy.filter { !$0.provider.isEmpty && gap.problem.contains($0.provider) }
      .compactMap { TrackerWords.tag($0.origin) }.first
  }

  /// "Next: New York → Lisbon. Leaves 26 March, 21:30, New York time", for the head of a trip.
  static func next(_ trip: Trip, at now: Date) -> String? {
    guard let (part, isEnd) = trip.next(at: now), let time = isEnd ? part.end : part.start
    else { return nil }
    let word = isEnd ? end(part.kind) : start(part.kind)
    let isDay = isEnd ? part.endsSomeTime : part.startsSomeTime
    let hour = isDay ? "" : ", \(time.hourWords), \(String(localized: "\(time.town) time"))"
    let when = "\(word) \(time.dayWords())\(hour)"
    let said = String(localized: "Next: \(TrackerWords.seen(title(part))). \(when)")
    return TrackerWords.tag(part.origin).map { "\(said) \u{B7} \($0)" } ?? said
  }

  static func event(_ part: TripPart) -> TimelineEvent {
    let time = part.start ?? part.end
    let hasHour = part.start != nil && !part.startsSomeTime
    return TimelineEvent(
      id: part.id, at: hasHour ? part.start?.shown : nil, day: time?.day,
      title: TrackerWords.seen(title(part)), detail: lines(part).joined(separator: " \u{B7} "),
      // Its times and its tag say how it stands. "Next" would be wrong of what is over or cancelled.
      state: .unknown(part.status.rawValue), tag: tag(part), action: open)
  }

  private static func tag(_ part: TripPart) -> String? {
    switch part.status {
    case .changed: String(localized: "Changed")
    case .cancelled: String(localized: "Cancelled")
    case .booked: nil
    }
  }

  private static func title(_ part: TripPart) -> String {
    let places = [part.startPlace, part.endPlace].filter { !$0.isEmpty }
    // Only a way has two ends. A room is where it is, and a car mostly goes back to its desk.
    if part.isMove, places.count == 2, places[0] != places[1] {
      return places.joined(separator: " → ")
    }
    return part.provider.isEmpty ? places.first ?? part.name : part.name
  }

  /// Each time with the zone of its own place, as two of one part can have two.
  static func lines(_ part: TripPart) -> [String] {
    let title = title(part)
    var lines = [
      part.start.map { said(start(part.kind), $0, isDay: part.startsSomeTime, after: nil) },
      part.end.map { said(end(part.kind), $0, isDay: part.endsSomeTime, after: part.start) },
      underway(part),
      part.start == nil ? notKnown(start(part.kind)) : nil,
      part.end == nil ? notKnown(end(part.kind)) : nil,
    ].compactMap(\.self)
    let place = part.startPlace == part.endPlace || !part.isMove ? part.startPlace : ""
    let back = part.kind == .car && part.endPlace != part.startPlace ? part.endPlace : ""
    for text in [part.provider, part.service, part.reference, place, back, part.hours]
    where !text.isEmpty && text != title && !title.hasSuffix(text) && !title.hasPrefix(text) {
      lines.append(TrackerWords.seen(text))
    }
    for (time, words) in [(part.start, start(part.kind)), (part.end, end(part.kind))] {
      if let note = time.flatMap({ clockNote($0, words) }) { lines.append(note) }
    }
    if let tag = TrackerWords.tag(part.origin) { lines.append(tag) }
    return lines
  }

  /// "Leaves 21:30, New York time", and with the day where that is another one than of the start.
  private static func said(_ word: String, _ time: PlaceTime, isDay: Bool, after start: PlaceTime?)
    -> String
  {
    if isDay { return "\(word) \(time.dayWords())" }
    let zone = String(localized: "\(time.town) time")
    return start?.day == time.day || start == nil
      ? "\(word) \(time.hourWords), \(zone)"
      : "\(word) \(time.dayWords()), \(time.hourWords), \(zone)"
  }

  private static func notKnown(_ word: String) -> String {
    String(localized: "\(word): nobody has said when")
  }

  /// How long it really takes, which two clocks do not show.
  private static func underway(_ part: TripPart) -> String? {
    guard part.isMove, let start = part.start?.moment, let end = part.end?.moment, end > start
    else { return nil }
    let time = Duration.seconds(end.timeIntervalSince(start)).formatted(
      .units(allowed: [.days, .hours, .minutes], width: .abbreviated))
    return String(localized: "\(time) on the way")
  }

  private static func clockNote(_ time: PlaceTime, _ word: String) -> String? {
    switch time.clockChange {
    case .skipped:
      String(localized: "\(word) at an hour that the clocks skip that night. Check the time.")
    case .twice:
      String(localized: "\(word) in an hour that comes twice that night. Check which one is meant.")
    case nil: nil
    }
  }

  private static func start(_ kind: TripPart.Kind) -> String {
    switch kind {
    case .flight: String(localized: "Leaves")
    case .hotel: String(localized: "From")
    case .car: String(localized: "Picked up")
    case .other: String(localized: "Begins")
    }
  }

  private static func end(_ kind: TripPart.Kind) -> String {
    switch kind {
    case .flight: String(localized: "Lands")
    case .hotel: String(localized: "Until")
    case .car: String(localized: "Goes back")
    case .other: String(localized: "Ends")
    }
  }
}
