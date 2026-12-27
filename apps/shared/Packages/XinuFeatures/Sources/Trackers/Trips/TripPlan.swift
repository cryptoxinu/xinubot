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

/// What does not fit together in a journey. Every day is that of the place.
struct TripHole: Equatable, Sendable, Identifiable {
  let day: String?
  let problem: String
  var id: String { "\(day ?? "") \(problem)" }
}

struct Trip: Equatable, Sendable, Identifiable {
  let name: String
  /// In the order in which they begin, and what was cancelled at the end.
  let parts: [TripPart]
  let holes: [TripHole]
  var id: String { TrackerOrder.folded(name) }

  var begins: Date? { parts.lazy.filter { !$0.isCancelled }.compactMap(\.begins).min() }
  var ends: Date? { parts.lazy.filter { !$0.isCancelled }.compactMap(\.ends).max() }

  /// Nothing of it lies ahead. One without a time, or that was cancelled as a whole, is told by its parts.
  func isOver(at now: Date) -> Bool {
    guard let end = ends ?? parts.compactMap(\.ends).max() else { return false }
    return end < now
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
  static func all(_ rows: [TrackerRow], now: Date) -> (ahead: [Trip], over: [Trip]) {
    let parts = rows.map(TripPart.init)
    let trips = Dictionary(grouping: parts) { TrackerOrder.folded($0.trip) }.values.map(of)
    func order(_ a: Trip, _ b: Trip) -> Bool {
      let (x, y) = (a.begins ?? .distantFuture, b.begins ?? .distantFuture)
      return x == y ? a.id < b.id : x < y
    }
    return (
      trips.filter { !$0.isOver(at: now) }.sorted(by: order),
      trips.filter { $0.isOver(at: now) }.sorted { order($1, $0) }
    )
  }

  static func of(_ parts: [TripPart]) -> Trip {
    let ordered = parts.sorted { a, b in
      if a.isCancelled != b.isCancelled { return b.isCancelled }
      let (x, y) = (a.begins ?? .distantFuture, b.begins ?? .distantFuture)
      return x == y ? a.id < b.id : x < y
    }
    let named = parts.min { $0.id < $1.id }?.trip ?? ""
    return Trip(
      name: named.allSatisfy(\.isWhitespace) ? String(localized: "Without a trip") : named,
      parts: ordered, holes: TripHoles.of(ordered.filter { !$0.isCancelled }))
  }
}
