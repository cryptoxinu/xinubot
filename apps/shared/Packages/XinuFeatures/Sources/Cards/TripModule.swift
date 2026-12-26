import Look
import SwiftUI
import XinuCards
import XinuKit
import XinuProtocol

public enum TripModule: CardModule {
  public static let kind = CardKind.trip
  public static let opensAsPage = true

  public static func model(_ card: CardRecord) throws -> KitView {
    guard case .trip(let body) = card.body else { throw WrongBody() }
    return PlainViews.trip(body, of: card.id)
  }

  public static func actions(_ model: KitView, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: KitView, _ context: CardContext) -> some View {
    PlainView(model, context)
  }

  public static func detail(_ model: KitView, _ context: CardContext) -> some View {
    PlainView(model, context)
  }
}

/// A time as the clock at that place shows it. It is never moved to the time zone of this device.
enum LocalTime {
  /// The start and the end as a view writes a time, without a zone. An end that is not after its start is none.
  static func both(_ start: JSONValue, _ end: JSONValue) -> (start: String?, until: String?) {
    let (from, to) = (read(start), read(end))
    guard let from, let to else { return (from.map(written), to.map(written)) }
    return (written(from), to.date > from.date ? written(to) : nil)
  }

  private static func written(_ moment: Moment) -> String {
    let style = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
    return moment.hasTime
      ? moment.date.formatted(style.time(includingFractionalSeconds: false)).prefix(16).description
      : moment.date.formatted(style)
  }

  /// One time with its year, and with the zone that it is written in. Nil when it cannot be read.
  static func whole(_ value: JSONValue) -> String? {
    guard let moment = read(value) else { return nil }
    let year = moment.date.formatted(Date.FormatStyle(timeZone: zone).year())
    let words = "\(day(moment)), \(year)"
    guard case .object(let fields) = value, case .string(let place)? = fields["timeZone"]
    else { return words }
    return "\(words) (\(place))"
  }

  private struct Moment {
    let date: Date
    let hasTime: Bool
  }

  private static let zone = TimeZone(identifier: "UTC")!

  /// `2027-05-03T14:05`, with or without an offset, alone or as `local` or `at` in an object.
  private static func read(_ value: JSONValue) -> Moment? {
    switch value {
    case .string(let text):
      let local = String(text.prefix(16))
      if let date = try? Date(
        local + ":00Z", strategy: .iso8601), local.count == 16
      {
        return Moment(date: date, hasTime: true)
      }
      let day = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
      return (try? Date(String(text.prefix(10)), strategy: day)).map {
        Moment(date: $0, hasTime: false)
      }
    case .object(let fields):
      return (fields["local"] ?? fields["at"] ?? fields["date"]).flatMap(read)
    default: return nil
    }
  }
}
