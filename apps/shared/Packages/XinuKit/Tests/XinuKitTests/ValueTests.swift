import Foundation
import Testing
import XinuProtocol

@testable import XinuKit

/// Values that are worked out of two others, and what stands beside them.
@MainActor @Suite struct ValueTests {
  private let kitchen = Drawn.id(17)
  private func clock(_ day: String) -> Clock {
    let clock = Drawn.clock
    return clock.at(clock.stamp(day).date ?? .now)
  }

  private func said(_ id: BlockId, _ model: KitModel, _ clock: Clock) -> String? {
    guard case .stat(let stat)? = model.view.block(id) else { return nil }
    return StatWords(stat, clock).sum
  }

  @Test func whatIsLeftAndForHowLong() {
    let (model, now) = (KitModel(kitchen.view), clock("2027-03-11"))
    #expect(said("open", model, now) == "5,697.50 EUR")
    #expect(said("months", model, now) == "9.5")
    #expect(said("fitters", model, now) == "26 days")
  }

  /// The slider is a side of "per", so the number moves under the finger.
  @Test func aNumberFollowsTheSliderThatItStandsOn() {
    let model = KitModel(kitchen.view)
    model.set("aside", to: .number(1000))
    #expect(said("months", model, clock("2027-03-11")) == "5.7")
  }

  /// Without a day of the device it stands as the host counted; then it is counted for each day anew.
  @Test func daysAreCountedOnTheDayTheyAreLookedAt() {
    let model = KitModel(kitchen.view)
    let seen = ["2027-03-12", "2027-04-05", "2027-04-06", "2027-04-07", "2027-04-09"].map { day in
      model.look(on: day)
      return said("fitters", model, clock(day))
    }
    #expect(seen == ["25 days", "1 day", "Today", "1 day ago", "3 days ago"])
  }

  /// The words of the bot, such as "days to go", stand only while there are some.
  @Test func theWordsOfTheBotStandWhileThereAreDays() {
    func said(_ days: Double) -> String? {
      let worked = Worked(
        rule: .until, a: .text("2027-04-06"), result: .number(days), unit: "days to go")
      return Value.worked(worked).amount(clock("2027-03-11"))
    }
    #expect([12, 1, 0, -2].map { said($0) } == ["12 days to go", "1 day", "Today", "2 days ago"])
  }

  @Test func aNumberSaysWhatItDoesNotHold() {
    let sum = Worked(rule: .sum, result: .number(575), missing: 1, unit: "EUR")
    let stat = StatWords(
      StatBlock(id: "s", value: .worked(sum), note: .text("so far")), clock("2027-03-11"))
    #expect(stat.note == "1 not known · so far")
    #expect(stat.spoken.contains("1 not known"))
  }

  /// The head says how old the oldest part is. A row that was read at another time says so itself.
  @Test func aRowSaysWhenItWasReadWhereTheHeadDoesNot() {
    guard case .list(let list)? = kitchen.view.block("next") else { return #expect(Bool(false)) }
    let now = clock("2027-03-11")
    let rows = list.rows.map {
      ListRowWords($0, in: list, number: 1, now, readAt: kitchen.view.asOf).detail
    }
    #expect(rows == ["Tue 6 Apr · read 7:40", "Fri 9 Apr"])
    let table = TableBlock(
      id: "t", columns: [Column(key: "n", title: "Name")],
      rows: [TableRow(cells: ["n": .string("A")], readAt: "2027-03-08")])
    #expect(TableWords(table, now, readAt: kitchen.view.asOf).read(table.rows[0]) == "read Mon")
    #expect(TableWords(table, now, readAt: 1_804_464_000_000).read(table.rows[0]) == nil)
  }

  /// A chart is in one unit, whether it says that itself or its lines do.
  @Test func theUnitOfTheLinesIsTheUnitOfTheChart() {
    let line = Series(name: "Slept", values: [.value(7), .value(5)], unit: "h")
    let chart = ChartBlock(id: "c", kind: .line, x: ["2027-03-10", "2027-03-11"], series: [line])
    #expect(ChartWords(chart, clock("2027-03-11")).said(7) == "7 h")
  }
}
