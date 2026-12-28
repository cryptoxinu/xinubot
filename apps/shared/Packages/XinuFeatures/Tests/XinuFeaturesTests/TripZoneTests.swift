import Foundation
import Testing
import XinuKit
import XinuProtocol

@testable import XinuFeatures

/// The parts of a trip in the order in which they really happen, each on the clock of its own place (L25 rule 32).
@Suite struct TripZoneTests {
  private static let york = "America/New_York"
  private static let london = "Europe/London"

  private func parts(_ rows: [TrackerRow]) -> [TripPart] { rows.map(TripPart.init) }

  /// The rows of `daemon.trip_zones`: New York turns its clocks back on this night.
  @Test func aTripOverAClockChangeIsInItsTrueOrder() {
    func bus(_ number: Int, _ name: String, _ from: String, _ to: String, _ zone: String)
      -> TrackerRow
    {
      TrackerRows.part(
        number, "other", "Example Lines", service: name,
        TrackerRows.time("2035-11-04T\(from)", zone), TrackerRows.time("2035-11-04T\(to)", zone))
    }
    let trip = Trip.of(
      parts([
        bus(1, "late bus", "02:10", "02:40", Self.york),
        bus(2, "early train", "05:45", "06:30", Self.london),
        bus(3, "night bus", "01:30", "01:50", Self.york),
        bus(4, "second train", "06:50", "07:30", Self.london),
      ]))
    #expect(trip.parts.map(\.service) == ["night bus", "early train", "second train", "late bus"])
    // Every time stays as its own place shows it.
    let events = trip.parts.map(TripKit.event)
    #expect(
      events.map(\.at) == [
        "2035-11-04T01:30", "2035-11-04T05:45", "2035-11-04T06:50", "2035-11-04T02:10",
      ])
    #expect(events[0].detail?.contains("New York time") == true)
    #expect(events[1].detail?.contains("London time") == true)
    #expect(events[0].detail?.contains("twice") == true)
    #expect(events[3].detail?.contains("twice") == false)
  }

  private static let hours: [(String, String, PlaceTime.ClockChange?)] = [
    ("2027-10-31T02:30", "Europe/Berlin", .twice),
    ("2027-10-31T01:30", "Europe/London", .twice),
    ("2035-11-04T01:30", "America/New_York", .twice),
    ("2027-03-28T02:30", "Europe/Berlin", .skipped),
    ("2027-03-14T02:30", "America/New_York", .skipped),
    ("2027-10-31T03:30", "Europe/Berlin", nil),
    ("2027-10-31T01:30", "Europe/Berlin", nil),
    ("2027-06-01T02:30", "Asia/Tokyo", nil),
  ]

  @Test(arguments: Self.hours)
  func anHourThatComesTwiceOrNeverIsKnown(
    local: String, zone: String, change: PlaceTime.ClockChange?
  ) throws {
    let time = try #require(PlaceTime(local, zone))
    #expect(time.clockChange == change)
  }

  @Test func whatIsNoTimeIsNone() {
    #expect(PlaceTime("2027-02-30T10:00", Self.london) == nil)
    #expect(PlaceTime("2027-02-20T24:00", Self.london) == nil)
    #expect(PlaceTime("2027-02-20T10:00", "Europe/Nowhere") == nil)
    #expect(PlaceTime(.string("2027-02-20T10:00")) == nil)
  }

  /// It leaves in the evening and lands the next morning, by clocks five hours apart.
  @Test func aFlightSaysBothZonesAndHowLongItTakes() throws {
    let flight = TripPart(
      TrackerRows.part(
        1, "flight", "Example Air", service: "EX 12",
        TrackerRows.time("2027-05-03T21:30", Self.york),
        TrackerRows.time("2027-05-04T09:30", Self.london), from: "New York", to: "London"))
    let (begins, ends) = (try #require(flight.begins), try #require(flight.ends))
    #expect(ends.timeIntervalSince(begins) == 7 * 3600)
    let lines = TripKit.lines(flight)
    #expect(lines[0].contains("New York time"))
    #expect(lines[1].contains("London time") && lines[1].contains("4"))
    #expect(TripKit.event(flight).title == "New York → London")
  }

  /// What does not fit is said by the Mac alone, and a word from outside in it is marked.
  @Test func whatDoesNotFitComesFromTheMac() throws {
    let rows = [
      TrackerRows.part(
        1, "flight", "Example Air", TrackerRows.time("2027-05-03T09:00", Self.london),
        TrackerRows.time("2027-05-03T12:00", Self.york)),
      TrackerRows.part(
        2, "car", "Example Cars", TrackerRows.time("2027-05-03T13:00", Self.york),
        TrackerRows.time("2027-05-05T11:00", Self.york), origin: .untrusted),
    ]
    let gaps = [
      TripGap(date: "3 May", problem: "Example Cars is closed when you land"),
      TripGap(date: "4 May", problem: "No room for the night"),
    ]
    let (ahead, _) = Trip.all(
      rows, gaps: [TripGaps(trip: " two  Cities", gaps: gaps)], now: .distantPast)
    let trip = try #require(ahead.first)
    #expect(trip.gaps == gaps)
    guard case .list(let list)? = TripKit.view(trip).blocks.last else {
      Issue.record("The gap is not shown")
      return
    }
    #expect(list.rows.map(\.tag) == ["From outside", nil])
    #expect(TripKit.view(Trip.of(parts(rows))).blocks.count == 1)
  }

  @Test func whatWasCancelledStandsLastAndIsNotNext() {
    let trip = Trip.of(
      parts([
        TrackerRows.part(
          1, "hotel", "Pension Alder", TrackerRows.time("2027-05-01T15:00", Self.london),
          TrackerRows.time("2027-05-02T11:00", Self.london), status: "cancelled"),
        TrackerRows.part(
          2, "flight", "Example Air", TrackerRows.time("2027-05-01T09:00", Self.york),
          TrackerRows.time("2027-05-01T21:00", Self.london)),
      ]))
    #expect(trip.parts.map(\.id) == [2, 1].map(TrackerRows.id))
    let event = TripKit.event(trip.parts[1])
    #expect(event.tag == "Cancelled")
    #expect(event.state == .unknown("cancelled"))
  }

  /// Of the second part nobody has said when it ends, so nothing says that the trip is over.
  @Test func aTripWithAnOpenEndIsNotOver() throws {
    let past = TrackerRows.part(
      1, "flight", "Example Air", TrackerRows.time("2027-04-01T09:00", Self.london),
      TrackerRows.time("2027-04-01T11:00", Self.london))
    let open = TrackerRows.part(
      2, "hotel", "Pension Alder", TrackerRows.time("2027-04-01T15:00", Self.london), nil)
    let now = try #require(PlaceTime("2027-05-02T00:00", Self.london)).moment
    #expect(Trip.all([past, open], now: now).over.isEmpty)
    #expect(Trip.all([past], now: now).ahead.isEmpty)
    let lines = TripKit.lines(TripPart(open))
    #expect(lines.contains("Until: nobody has said when"))
    let nothing = TripPart(TrackerRows.part(3, "car", "Example Cars", nil, nil))
    #expect(TripKit.lines(nothing).count { $0.hasSuffix("nobody has said when") } == 2)
  }

  /// Before a flight it is the flight, in the air its landing, and what was cancelled never comes next.
  @Test func aTripSaysWhatComesNext() throws {
    func moment(_ local: String, _ zone: String) throws -> Date {
      try #require(PlaceTime(local, zone)).moment
    }
    let trip = Trip.of(
      parts([
        TrackerRows.part(
          1, "flight", "Example Air", service: "EX 412",
          TrackerRows.time("2027-03-26T21:30", Self.york),
          TrackerRows.time("2027-03-27T09:20", Self.london), from: "New York", to: "London"),
        TrackerRows.part(
          2, "car", "Example Cars", TrackerRows.time("2027-03-26T22:00", Self.york),
          TrackerRows.time("2027-03-29T18:00", Self.london), status: "cancelled"),
        TrackerRows.part(
          3, "hotel", "Pension Alder", TrackerRows.time("2027-03-27T00:00", Self.london), nil,
          origin: .untrusted),
      ]))
    let before = try #require(TripKit.next(trip, at: moment("2027-03-20T12:00", Self.london)))
    #expect(before.hasPrefix("Next: New York → London. Leaves "))
    #expect(before.contains(KitHour.words(21 * 60 + 30)) && before.hasSuffix("New York time"))
    let above = try #require(TripKit.next(trip, at: moment("2027-03-27T03:00", Self.london)))
    #expect(
      above.hasPrefix("Next: New York → London. Lands ")
        && above.contains(KitHour.words(9 * 60 + 20)))
    let landed = try #require(TripKit.next(trip, at: moment("2027-03-27T10:00", Self.london)))
    #expect(landed.hasPrefix("Next: Pension Alder. From ") && !landed.contains(KitHour.words(0)))
    let mark = try #require(TrackerWords.tag(.untrusted))
    #expect(landed.hasSuffix(mark), "a word from outside is marked here too")
    #expect(try TripKit.next(trip, at: moment("2027-04-02T00:00", Self.london)) == nil)
  }

  /// The rail and the line below it say the hour in one way.
  @Test func anHourIsWrittenInOneWay() throws {
    let time = try #require(PlaceTime("2027-03-14T02:05", Self.london))
    #expect(time.hourWords == KitHour.words(125))
  }

  @Test func tripsAreGroupedAndTheNextOneIsFirst() throws {
    func flight(_ number: Int, _ day: String, _ trip: String) -> TrackerRow {
      TrackerRows.part(
        number, "flight", "Example Air", TrackerRows.time("\(day)T09:00", Self.london),
        TrackerRows.time("\(day)T11:00", Self.london), trip: trip)
    }
    let now = try #require(PlaceTime("2027-05-02T00:00", Self.london)).moment
    let (ahead, over) = Trip.all(
      [
        flight(1, "2027-07-01", "Coast"), flight(2, "2027-05-03", "Two cities"),
        flight(3, "2027-04-01", "Hills"), flight(4, "2027-05-05", " two  Cities"),
        flight(5, "2027-04-20", "Lakes"),
      ], now: now)
    #expect(ahead.map(\.name) == ["Two cities", "Coast"])
    #expect(ahead.first?.parts.count == 2)
    #expect(over.map(\.name) == ["Lakes", "Hills"])
  }
}
