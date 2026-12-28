import Foundation
import Testing

@testable import XinuPlatform

/// The days of the owner, as the phone adds them up.
@Suite("health.days") struct DayNumbersTests {
  private let zone = TimeZone(identifier: "Europe/Amsterdam")!

  private func at(_ text: String) throws -> Date {
    try Date(text, strategy: .iso8601)
  }

  @Test func theLastDaysAreTheOwnersAndTheOldestIsFirst() throws {
    // Half past midnight where the owner is, and still the day before in Greenwich.
    let days = CalendarDay.last(3, until: try at("2027-01-18T23:30:00Z"), in: zone)
    #expect(days.map(\.name) == ["2027-01-17", "2027-01-18", "2027-01-19"])
    #expect(try days.last?.time.start == at("2027-01-18T23:00:00Z"))
    #expect(try days.last?.night.start == at("2027-01-18T17:00:00Z"))
    #expect(try days.first?.night.start == at("2027-01-16T17:00:00Z"))
  }

  @Test func aDayOnWhichTheClocksChangeIsAsLongAsItIs() throws {
    let spring = CalendarDay.last(2, until: try at("2027-03-29T10:00:00Z"), in: zone)
    #expect(spring.map(\.name) == ["2027-03-28", "2027-03-29"])
    #expect(spring.map(\.time.duration) == [23 * 3600, 24 * 3600])
    let autumn = CalendarDay.last(2, until: try at("2027-10-31T22:30:00Z"), in: zone)
    #expect(autumn.map(\.name) == ["2027-10-30", "2027-10-31"])
    #expect(autumn.map(\.time.duration) == [24 * 3600, 25 * 3600])
    // The next day begins where this one ends.
    #expect(autumn[0].time.end == autumn[1].time.start)
  }

  @Test func aNightThatTwoDevicesWroteCountsOnce() throws {
    let night = DateInterval(start: Date(timeIntervalSince1970: 0), duration: 24 * 3600)
    let span = { (from: Double, to: Double) in
      DateInterval(
        start: Date(timeIntervalSince1970: from * 3600), end: Date(timeIntervalSince1970: to * 3600)
      )
    }
    #expect(night.minutes(coveredBy: []) == 0)
    #expect(night.minutes(coveredBy: [span(5, 9), span(4, 8), span(5, 6)]) == 5 * 60)
    // One that was awake in between, and one that reaches over the end.
    #expect(night.minutes(coveredBy: [span(1, 2), span(3, 4), span(23, 26)]) == 3 * 60)
  }
}
