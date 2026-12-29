import Foundation
import XinuCards
import XinuProtocol

/// One part of a journey, as its row in the tracker says it.
struct TripPart: Equatable, Sendable, Identifiable {
  enum Kind: String, Sendable { case flight, hotel, car, other }
  enum Status: String, Sendable { case booked, changed, cancelled }

  let id: RecordId
  let trip: String
  let kind: Kind
  let provider: String
  let reference: String
  let service: String
  let start: PlaceTime?
  let end: PlaceTime?
  let startPlace: String
  let endPlace: String
  let hours: String
  let status: Status
  let origin: Origin

  init(_ row: TrackerRow) {
    func text(_ field: String) -> String {
      if case .string(let text)? = row.data[field] { text } else { "" }
    }
    id = row.id
    origin = row.origin
    trip = text("trip")
    kind = Kind(rawValue: text("kind")) ?? .other
    (provider, reference, service) = (text("provider"), text("reference"), text("service"))
    (start, end) = (PlaceTime(row.data["start"]), PlaceTime(row.data["end"]))
    (startPlace, endPlace, hours) = (text("start_place"), text("end_place"), text("hours"))
    status = Status(rawValue: text("status")) ?? .booked
  }

  var isCancelled: Bool { status == .cancelled }
  /// Whoever is on the way sleeps there. A room and a car stay where they are.
  var isMove: Bool { kind == .flight || kind == .other }
  /// Only the day of such a stay is known, and a mail writes that as midnight.
  var startsSomeTime: Bool { kind == .hotel && start?.hour == "00:00" }
  var endsSomeTime: Bool { kind == .hotel && end?.hour == "00:00" }

  /// Where it stands among the others. A stay of which only the day is known comes after what brings the owner there.
  /// Nil: nobody has said when.
  var begins: Date? {
    guard let time = start ?? end else { return nil }
    return startsSomeTime ? (time.at("23:59") ?? time).moment : time.moment
  }

  var ends: Date? {
    guard let time = end ?? start else { return nil }
    return end == nil && startsSomeTime || end != nil && endsSomeTime
      ? (time.at("23:59") ?? time).moment : time.moment
  }

  var name: String {
    let words = [provider, isMove ? service : ""].filter { !$0.isEmpty }
    return words.isEmpty ? String(localized: "A booking") : words.joined(separator: " ")
  }
}

struct Trip: Equatable, Sendable, Identifiable {
  let name: String
  /// In the order in which they begin, and what was cancelled at the end.
  let parts: [TripPart]
  /// What does not fit together, in the words of the Mac: only there it is known whether a desk is still open when a flight
  /// lands.
  let gaps: [TripGap]
  var id: String { TrackerOrder.folded(name) }

  var begins: Date? { parts.lazy.filter { !$0.isCancelled }.compactMap(\.begins).min() }
  var ends: Date? { parts.lazy.filter { !$0.isCancelled }.compactMap(\.ends).max() }

  /// Nothing of it lies ahead. As long as nobody has said when a part ends, it can still go on. A trip that was cancelled
  /// as a whole is told by the times that it had.
  func isOver(at now: Date) -> Bool {
    let live = parts.filter { !$0.isCancelled }
    if live.isEmpty { return parts.compactMap(\.ends).max().map { $0 < now } ?? false }
    return live.allSatisfy { part in part.end != nil && part.ends.map { $0 < now } == true }
  }

  /// What happens next: a part that begins, or one under way that ends. Nil: nothing of it lies ahead, or nobody has said when.
  func next(at now: Date) -> (part: TripPart, isEnd: Bool)? {
    var first: (part: TripPart, isEnd: Bool, at: Date)?
    for part in parts where !part.isCancelled {
      let starts = part.start == nil ? nil : part.begins
      let stops = part.end == nil ? nil : part.ends
      for (time, isEnd) in [(starts, false), (stops, true)] {
        guard let time, time >= now, time < first?.at ?? .distantFuture else { continue }
        first = (part, isEnd, time)
      }
    }
    return first.map { ($0.part, $0.isEnd) }
  }

  /// "7 May to 11 May", by the first and the last day of its places.
  var days: String? {
    let live = parts.filter { !$0.isCancelled }
    let first = live.compactMap { part in part.begins.map { ($0, (part.start ?? part.end)?.day) } }
      .min { $0.0 < $1.0 }
    let last = live.compactMap { part in part.ends.map { ($0, (part.end ?? part.start)?.day) } }
      .max { $0.0 < $1.0 }
    guard let from = first?.1, let to = last?.1 else { return nil }
    return from == to
      ? PlaceTime.words(ofDay: from)
      : String(localized: "\(PlaceTime.words(ofDay: from)) to \(PlaceTime.words(ofDay: to))")
  }

  /// What lies ahead, the next one first, and then what is over, the latest first.
  static func all(
    _ rows: [TrackerRow], gaps: [TripGaps] = [], now: Date
  ) -> (ahead: [Trip], over: [Trip]) {
    let gaps = Dictionary(gaps.map { (TrackerOrder.folded($0.trip), $0.gaps) }) { $0 + $1 }
    let parts = Dictionary(grouping: rows.map(TripPart.init)) { TrackerOrder.folded($0.trip) }
    let trips = parts.map { name, parts in of(parts, gaps: gaps[name] ?? []) }
    func order(_ a: Trip, _ b: Trip) -> Bool {
      let (x, y) = (a.begins ?? .distantFuture, b.begins ?? .distantFuture)
      return x == y ? a.id < b.id : x < y
    }
    return (
      trips.filter { !$0.isOver(at: now) }.sorted(by: order),
      trips.filter { $0.isOver(at: now) }.sorted { order($1, $0) }
    )
  }

  static func of(_ parts: [TripPart], gaps: [TripGap] = []) -> Trip {
    let ordered = parts.sorted { a, b in
      if a.isCancelled != b.isCancelled { return b.isCancelled }
      let (x, y) = (a.begins ?? .distantFuture, b.begins ?? .distantFuture)
      return x == y ? a.id < b.id : x < y
    }
    let named = parts.min { $0.id < $1.id }?.trip ?? ""
    return Trip(
      name: named.allSatisfy(\.isWhitespace) ? String(localized: "Without a trip") : named,
      parts: ordered, gaps: gaps)
  }
}
