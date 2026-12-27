import Foundation
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// Numbers, dates and times as the region of the device writes them, and time that runs while it is looked at.
@MainActor @Suite struct RegionTests {
  private static func clock(_ region: String, at now: String = "2027-03-11T09:41") -> Clock {
    Clock(
      now: Drawn.clock.stamp(now).date ?? .now, locale: Locale(identifier: region),
      calendar: Calendar(identifier: .gregorian), timeZone: .gmt)
  }

  private func view(_ blocks: String, _ more: String = "") throws -> KitView {
    try TrustTests.view(blocks, more)
  }

  private func stat(_ text: String) throws -> StatBlock {
    let view = try view("{\"type\":\"stat\",\"id\":\"s\",\(text)}")
    guard case .stat(let stat)? = view.block("s") else { throw CocoaError(.coderInvalidValue) }
    return stat
  }

  private func list(_ text: String) throws -> (KitView, ListBlock) {
    let view = try view("{\"type\":\"list\",\"id\":\"l\",\(text)}")
    guard case .list(let list)? = view.block("l") else { throw CocoaError(.coderInvalidValue) }
    return (view, list)
  }

  // MARK: Numbers

  nonisolated static let sums = [
    ("en_US", "1,284.30 EUR", "1,284.30", "€12", "26.5%", "1,234,567", "2.5M"),
    ("de_DE", "1.284,30 EUR", "1.284,30", "12\u{a0}€", "26,5\u{a0}%", "1.234.567", "2,5\u{a0}Mio."),
    ("en_IN", "1,284.30 EUR", "1,284.30", "€12", "26.5%", "12,34,567", "25L"),
  ]

  @Test(arguments: sums) func aNumberIsWrittenAsTheRegionDoes(
    region: String, money: String, bare: String, sign: String, share: String, large: String,
    short: String
  ) {
    let clock = Self.clock(region)
    #expect(clock.amount(1284.3, unit: "EUR") == money)
    #expect(clock.number(1284.3, unit: "EUR") == bare)
    #expect(clock.amount(12, unit: "€") == sign)
    #expect(clock.amount(26.5, unit: "%") == share)
    #expect(clock.number(1_234_567) == large)
    #expect(clock.short(2_500_000) == short)
  }

  /// A sum that is words is written anew; what could be either of two numbers is left as the bot wrote it.
  @Test func whatABotWroteAsWords() {
    let german = Locale(identifier: "de_DE")
    #expect(Written.ofBot("12.50 EUR", in: german) == "12,50 EUR")
    #expect(Written.ofBot("1,284 EUR", in: german) == "1.284 EUR")
    for same in ["12.500 EUR", "Section 4.2", "3.5", "A 12.50 EUR ticket", "1.2.3.4"] {
      #expect(Written.ofBot(same, in: german) == same)
    }
  }

  @Test func whichUnitsAreMoney() {
    #expect(["EUR", "€", "$ a month", "EUR a year"].allSatisfy { Said.isMoney($0) })
    #expect(["min", "h", "%", "eur", "Eur", "KG", "°", ""].allSatisfy { !Said.isMoney($0) })
    #expect(!Said.isMoney(nil))
  }

  /// The lines of code and what VoiceOver says go through the same function as what is drawn.
  @Test func linesAndSpokenWordsToo() throws {
    let prices = [1200, 1301.5, 1240, 1250, 1260, 1270]
    let rows = prices.map { "{\"title\":\"Flat\",\"end\":\($0)}" }.joined(separator: ",")
    let (view, block) = try list("\"unit\":\"EUR\",\"rows\":[\(rows)]")
    let german = Self.clock("de_DE")
    let model = KitModel(view)
    let more = model.parts(of: .list(block), in: .card, german).last?.more
    #expect(more == "3 more, from 1.250 to 1.270 EUR")
    let row = ListRowWords(block.rows[1], in: block, number: 1, german)
    #expect(row.end == "1.301,50 EUR")
    #expect(row.spoken(german).contains("1.301,50 EUR"))
  }

  @Test func daysAndTimesToo() {
    let moment = "2027-02-09T15:30"
    let said = ["en_US", "de_DE", "en_IN"].map { region -> String in
      let clock = Self.clock(region)
      return clock.long(clock.stamp(moment)).replacing("\u{202f}", with: " ")
    }
    #expect(said[0] == "February 9, 3:30 PM")
    #expect(said[1] == "9. Februar, 15:30")
    #expect(said[2].lowercased() == "9 february, 3:30 pm")
  }

  // MARK: The day that the clocks change

  private static func newYork(_ now: String) throws -> Clock {
    try local("America/New_York", now)
  }

  private static func local(_ place: String, _ now: String) throws -> Clock {
    let zone = try #require(TimeZone(identifier: place))
    func clock(_ now: Date) -> Clock {
      Clock(
        now: now, locale: Locale(identifier: "en_US"), calendar: Calendar(identifier: .gregorian),
        timeZone: zone)
    }
    return clock(try #require(clock(.now).stamp(now).date))
  }

  /// In London half past two is an hour like every other on the night on which the clocks of New York skip it.
  @Test func anHourOfAnotherPlaceIsNotMoved() throws {
    let clock = try Self.newYork("2027-03-14T12:00")
    let said = { (words: String) in words.replacing("\u{202f}", with: " ") }
    let stamp = clock.stamp("2027-03-14T02:30")
    #expect(said(clock.short(stamp)) == "2:30 AM")
    #expect(said(clock.near(stamp)) == "2:30 AM")
    #expect(said(clock.long(stamp)) == "March 14, 2:30 AM")
    let event = TimelineEvent(
      at: "2027-03-14T02:30", day: "2027-03-14", title: "London", state: .unknown("cancelled"),
      tag: "Cancelled")
    let words = try #require(EventWords.all([event], current: nil, clock).first)
    #expect(said(words.spoken) == "2:30 AM. London. Cancelled")
    // A moment with its zone is still told on the clock of the device.
    #expect(said(clock.short(clock.stamp("2027-03-14T14:30:00Z"))) == "10:30 AM")
  }

  @Test(arguments: ["2027-03-14", "2027-11-07", "2027-06-01"])
  func threeInTheAfternoonIsThree(day: String) throws {
    let clock = try Self.newYork("\(day)T00:10")
    let said = { (words: String) in words.replacing("\u{202f}", with: " ") }
    #expect(said(clock.time(15 * 60)) == "3:00 PM")
    #expect(said(clock.time(0)) == "12:00 AM")
    #expect(said(clock.short(clock.stamp("\(day)T15:00"))) == "3:00 PM")
    #expect(said(clock.time(try #require(clock.stamp("\(day)T09:41").date))) == "9:41 AM")
  }

  /// The clocks have changed at 8:30, and there are 30 minutes until 9:00.
  @Test(arguments: ["2027-03-14", "2027-11-07", "2027-06-01"])
  func halfAnHourIsLeftUntilNine(day: String) throws {
    let clock = try Self.newYork("\(day)T08:30")
    #expect(Countdown("09:00", clock)?.left(clock) == "30:00")
    // The end of the day, on a day of 23, 25 and 24 hours.
    #expect(Countdown("24:00", clock)?.left(clock) == "15 h 30")
  }

  private func day(_ day: String, _ events: String, _ clock: Clock) throws -> CalendarWords {
    let view = try view(
      "{\"type\":\"calendar\",\"id\":\"d\",\"kind\":\"day\",\"day\":\"\(day)\",\"events\":[\(events)]}"
    )
    let block = try #require(view.block("d"))
    guard case .calendar(let calendar) = block else { throw CocoaError(.coderInvalidValue) }
    let model = KitModel(view)
    let rows = try #require(model.view.rows(of: block, state: model.standing))
    return CalendarWords(calendar, rows: rows, clock)
  }

  /// New York skips the hour from two to three on this day, and Nairobi never does. An event stands at the hour that its
  /// text says, in both.
  @Test(arguments: ["America/New_York", "Africa/Nairobi"])
  func anEventStandsAtItsHour(place: String) throws {
    let clock = try Self.local(place, "2027-03-14T00:10")
    let words = try day(
      "2027-03-14",
      """
      {"at":"2027-03-14T02:30","until":"2027-03-14T03:30","title":"Call"},
      {"at":"2027-03-14T15:00","until":"2027-03-14T16:30","title":"Visit"},
      {"at":"2027-03-14T23:00","until":"2027-03-14T24:00","title":"Train"}
      """, clock)
    #expect(words.events.map(\.start) == [2.5, 15, 23])
    #expect(words.events.map(\.end) == [3.5, 16.5, 24])
  }

  /// From a quarter to two it is 25 minutes until ten past three where an hour is skipped, and 85 elsewhere. Where an hour
  /// comes twice, it is 90 minutes from half past one until two, and 30 elsewhere.
  @Test(arguments: [
    ("America/New_York", "2027-03-14T01:45", "03:10", Optional(25)),
    ("Africa/Nairobi", "2027-03-14T01:45", "03:10", nil),
    ("America/New_York", "2027-11-07T01:30", "02:00", nil),
    ("Africa/Nairobi", "2027-11-07T01:30", "02:00", Optional(30)),
  ])
  func howLongUntilTheNextOne(place: String, now: String, at: String, minutes: Int?) throws {
    let clock = try Self.local(place, now)
    let today = String(now.prefix(10))
    let words = try day(today, "{\"at\":\"\(today)T\(at)\",\"title\":\"Call\"}", clock)
    let event = try #require(words.events.first)
    #expect(words.detail(event) == minutes.map(KitWords.inMinutes))
  }

  /// In Santiago this Sunday starts at one, as the clocks skip midnight. The week has seven days all the same.
  @Test(arguments: ["America/Santiago", "Africa/Nairobi"])
  func aDayWithoutMidnightIsADay(place: String) throws {
    let clock = try Self.local(place, "2027-09-05T09:00")
    #expect(clock.near(clock.stamp("2027-09-06")) == KitWords.tomorrow)
    #expect(Countdown("2027-09-06", clock)?.left(clock) == KitWords.days(1))
    let view = try view(
      #"{"type":"calendar","id":"w","kind":"week","from":"2027-09-05","to":"2027-09-11"}"#)
    guard case .calendar(let week)? = view.block("w") else { throw CocoaError(.coderInvalidValue) }
    let words = CalendarWords(week, clock)
    let days = words.days(words.from, words.to)
    #expect(days.map(clock.key) == (5...11).map { "2027-09-\($0 < 10 ? "0" : "")\($0)" })
    #expect(days == days.map(clock.calendar.startOfDay))
  }

  // MARK: Countdown

  private func words(_ text: String, at now: String) throws -> StatWords {
    StatWords(try stat(text), Self.clock("en_GB", at: now))
  }

  /// "45 min" was right when it was sent. An hour later it is not.
  @Test func aTimeThatIsLeftIsWorkedOut() throws {
    let text = #""label":"Boarding","value":90,"unit":"min","until":"2027-03-11T11:11""#
    #expect(try words(text, at: "2027-03-11T09:41").sum == "1 h 30")
    #expect(try words(text, at: "2027-03-11T10:41").sum == "30:00")
    #expect(try words(text, at: "2027-03-09T07:11").sum == "2 d 4 h")
    let over = try words(text, at: "2027-03-11T11:11")
    #expect(over.sum == "Over")
    #expect(over.spoken == "Boarding. Over")
    let spoken = try words(text, at: "2027-03-11T09:41").spoken
    #expect(spoken.hasPrefix("Boarding. 1 hour") && spoken.hasSuffix("30 minutes left"))
  }

  /// A price that ends soon stays a price.
  @Test func aValueOfItsOwnKeepsItsPlace() throws {
    let text =
      #""label":"Early price","value":80,"unit":"EUR","until":"2027-03-14","note":"then 95 EUR""#
    let said = try words(text, at: "2027-03-11T09:41")
    #expect(said.sum == "80 EUR")
    #expect(said.note == "3 days left · then 95 EUR")
    #expect(try words(text, at: "2027-03-14T09:41").note == "Today · then 95 EUR")
    #expect(try words(text, at: "2027-03-15T09:41").note == "Over · then 95 EUR")
  }

  /// It is drawn anew by the minute, by the second in its last hour, and not at all once it is over or out of sight.
  @Test func itTicksOnlyWhileSomebodyLooks() {
    let start = Date(timeIntervalSinceReferenceDate: 0)
    let until = start.addingTimeInterval(3600 + 90)
    func ticks(_ isSeen: Bool) -> [TimeInterval] {
      CountdownTicks(until: until, isSeen: isSeen).entries(from: start, mode: .normal)
        .prefix(5000).map { $0.timeIntervalSince(start) }
    }
    #expect(ticks(true).prefix(4) == [0, 30, 90, 91])
    #expect(ticks(true).last == 3690)
    #expect(ticks(true).count == 3603)
    #expect(ticks(false) == [0])
  }
}
