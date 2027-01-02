import Foundation
import XinuProtocol

/// A question that is open, with what the owner has written so far. The row is as it was when they began: a change that
/// comes in meanwhile must not slip under their answer.
struct TrackerAsked: Equatable {
  let field: TrackerField
  /// It goes on only with what the owner changed themselves meanwhile, in another field.
  var row: TrackerRow
  /// The removals that this device knew of when the row was shown. After the next one all of this is dropped.
  let purges: Int
  /// What stands in the entry, or the option or the person that is picked.
  var text: String
  var date: Date
  var zone: String

  init(field: TrackerField, row: TrackerRow, purges: Int) {
    (self.field, self.row, self.purges) = (field, row, purges)
    let was = row.data[field.name]
    let time = PlaceTime(was)
    var day: Date?
    if case .string(let text)? = was { day = PlaceTime.date("\(text)T00:00") }
    text = TrackerEntry.text(was, field)
    date = time.flatMap { PlaceTime.date($0.shown) } ?? day ?? Self.today
    zone = time?.zone.identifier ?? TimeZone.current.identifier
  }

  /// Now on the clock of this device, read as if it were that of Greenwich, as the entry shows every time.
  private static var today: Date {
    let now = Date.now
    return now.addingTimeInterval(TimeInterval(TimeZone.current.secondsFromGMT(for: now)))
  }

  var spot: TrackerSpot { TrackerSpot(record: row.id, field: field.name) }
  var was: JSONValue? { row.data[field.name].flatMap { $0 == .null ? nil : $0 } }

  func read(_ locale: Locale) -> TrackerEntry.Read {
    switch field.type {
    case .select, .person: .value(text.isEmpty ? .null : .string(text))
    case .date: .value(.string(String(PlaceTime.words(date).prefix(10))))
    case .datetime:
      .value(.object(["local": .string(PlaceTime.words(date)), "timeZone": .string(zone)]))
    default: TrackerEntry.read(text, field, was: was, locale: locale)
    }
  }
}
