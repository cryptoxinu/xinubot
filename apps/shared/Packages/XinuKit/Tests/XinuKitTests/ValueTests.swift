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

  /// Rent and water are known and the power is not: no place gives the sum of two as that of three.
  @Test func noPlaceTakesAPartForTheWhole() throws {
    let costs = #"{"block":"bills","field":"cost"}"#
    let sum = "{\"rule\":\"sum\",\"of\":\(costs)}"
    let mean = "{\"rule\":\"mean\",\"of\":\(costs)}"
    let view = try TrustTests.view(
      """
      {"type":"table","id":"bills","title":"Bills","aside":\(sum),
       "columns":[{"key":"what","title":"What"},{"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
       "rows":[{"cells":{"what":"Rent","cost":900}},{"cells":{"what":"Power"}},
        {"cells":{"what":"Water","cost":40}}]},
      {"type":"list","id":"l","title":"All","aside":\(sum),"rows":[
       {"title":"All bills","end":\(sum)},{"title":"Each","end":3,"endNote":\(mean)},
       {"title":"Trips","end":{"rule":"sum","of":{"block":"bills","field":"cost"},"where":{"field":"what","is":"Power"}}}]},
      {"type":"stat","id":"left","label":"Left","value":{"rule":"left","a":"2040 EUR","b":\(sum)}},
      {"type":"stat","id":"mean","label":"Each","value":\(mean)},
      {"type":"stat","id":"note","label":"Paid","value":600,"unit":"EUR","note":\(sum)},
      {"type":"stat","id":"goal","label":"Paid","value":600,"unit":"EUR","goal":\(sum)},
      {"type":"stat","id":"both","label":"Paid","value":\(sum),"goal":\(sum)}
      """, #","actions":[],"aside":\#(sum)"#)
    let (model, now) = (KitModel(view), clock("2027-03-11"))
    let gap = "1 cost not known"
    #expect(model.view.aside?.amount(now, in: model.view) == "940 EUR · \(gap)")
    guard case .list(let list)? = model.view.block("l"),
      case .table(let bills)? = model.view.block("bills")
    else { throw CocoaError(.fileReadCorruptFile) }
    #expect(bills.aside?.amount(now, in: model.view) == "940 EUR · \(gap)")
    let parts = model.parts(of: .list(list), in: .page, now)
    #expect(list.asideWords(nil, parts, now, in: model.view) == "940 EUR · \(gap)")
    let rows = list.rows.map { ListRowWords($0, in: list, number: 1, now, view: model.view) }
    #expect(rows.map(\.end) == ["940 EUR", "3", "\u{2013}"])
    #expect(rows.map(\.endNote) == [gap, "470 EUR · \(gap)", gap])
    #expect(rows[2].spoken(now).contains("not known. \(gap)"))
    let stats = ["left", "mean", "note", "goal", "both"].map { id -> StatWords? in
      guard case .stat(let stat)? = model.view.block(id) else { return nil }
      return StatWords(stat, now, in: model.view)
    }
    #expect(
      stats.map(\.?.sum) == [
        "1,100 EUR", "470 EUR", "600 EUR", "600 of 940 EUR", "940 of 940 EUR",
      ])
    #expect(stats.map(\.?.note) == ["1 not known", gap, "940 EUR · \(gap)", gap, gap])
    let copied = KitCopy.words(of: model, block: nil)
    #expect(copied.contains("All bills\t940 EUR · \(gap)"))
  }

  /// With a time under the number as well, whoever hears the view hears what is missing.
  @Test func aCountdownDoesNotSilenceWhatIsMissing() {
    let sum = Worked(rule: .sum, result: .number(575), missing: 1, unit: "EUR")
    let stat = StatWords(
      StatBlock(id: "s", value: .worked(sum), until: "2027-03-12"), clock("2027-03-11"))
    #expect(stat.spoken.contains("1 not known"))
  }

  /// The head says how old the oldest part is. A row that was read at another time says so itself.
  @Test func aRowSaysWhenItWasReadWhereTheHeadDoesNot() {
    guard case .list(let list)? = kitchen.view.block("next") else { return #expect(Bool(false)) }
    let now = clock("2027-03-11")
    let rows = list.rows.map {
      ListRowWords($0, in: list, number: 1, now, view: kitchen.view).detail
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
