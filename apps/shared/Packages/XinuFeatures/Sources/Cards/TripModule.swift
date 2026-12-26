import Look
import SwiftUI
import XinuCards
import XinuProtocol

public enum TripModule: CardModule {
  public static let kind = CardKind.trip

  public static func model(_ card: CardRecord) throws -> TripCard {
    guard case .trip(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: TripCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: TripCard, _ context: CardContext) -> some View {
    TripView(trip: model, inFull: false)
  }

  public static func detail(_ model: TripCard, _ context: CardContext) -> some View {
    TripView(trip: model, inFull: true)
  }
}

private struct TripView: View {
  let trip: TripCard
  let inFull: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if !trip.trip.isEmpty { Text(trip.trip).font(Letters.message.semibold) }
      ForEach(Array(trip.segments.enumerated()), id: \.offset) { index, segment in
        if index > 0 { Hairline() }
        SegmentView(segment: segment, inFull: inFull)
      }
      ForEach(Array(trip.gaps.enumerated()), id: \.offset) { _, gap in
        NoteLine(
          symbol: "exclamationmark.triangle.fill", text: Text("\(gap.date): \(gap.problem)"),
          tint: Tint.danger)
      }
    }
  }
}

private struct SegmentView: View {
  let segment: TripSegment
  let inFull: Bool

  var body: some View {
    HStack(alignment: .top, spacing: Space.m) {
      Tile(symbol)
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(verbatim: places).font(Letters.message.medium)
        Text(verbatim: LocalTime.range(segment.start, segment.end)).font(Letters.second)
          .monospacedDigit()
        Text(verbatim: what).font(Letters.small).foregroundStyle(Tint.text2)
        if inFull, let hours = segment.hours, !hours.isEmpty {
          Text(verbatim: hours).font(Letters.small).foregroundStyle(Tint.text2)
        }
        switch segment.status {
        case .changed: note("Changed", Tint.danger)
        case .cancelled: note("Cancelled", Tint.danger)
        default: EmptyView()
        }
      }
      .strikethrough(segment.status == .cancelled, color: Tint.text2)
    }
    .accessibilityElement(children: .combine)
  }

  private func note(_ word: LocalizedStringKey, _ tint: Color) -> some View {
    Text(word).font(Letters.small.semibold).foregroundStyle(tint)
  }

  private var symbol: String {
    switch segment.kind {
    case .flight: "airplane"
    case .hotel: "bed.double"
    case .car: "car"
    default: "mappin.and.ellipse"
    }
  }

  private var places: String {
    [segment.startPlace, segment.endPlace].filter { !$0.isEmpty }
      .reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
      .joined(separator: " → ")
  }

  private var what: String {
    [segment.provider, segment.service, segment.reference].filter { !$0.isEmpty }
      .joined(separator: " · ")
  }
}

/// A time as the clock at that place shows it. It is never moved to the time zone of this device.
enum LocalTime {
  static func range(_ start: JSONValue, _ end: JSONValue) -> String {
    let (from, to) = (read(start), read(end))
    guard let from else { return to.map(day) ?? "" }
    guard let to else { return day(from) }
    if calendar.isDate(from.date, inSameDayAs: to.date), from.hasTime, to.hasTime {
      return "\(day(from)) – \(time(to))"
    }
    return "\(day(from)) – \(day(to))"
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
  private static let calendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar
  }()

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

  private static func day(_ moment: Moment) -> String {
    var style = Date.FormatStyle(timeZone: zone).weekday(.abbreviated).day().month(.abbreviated)
    if moment.hasTime { style = style.hour().minute() }
    return moment.date.formatted(style)
  }

  private static func time(_ moment: Moment) -> String {
    moment.date.formatted(Date.FormatStyle(timeZone: zone).hour().minute())
  }
}
