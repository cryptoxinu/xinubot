import CoreGraphics
import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// Rules of the drawing that every bot gets without asking for them.
@MainActor @Suite struct RuleTests {
  private func clock(_ drawn: Drawn) -> Clock {
    Clock(
      now: drawn.date, locale: Locale(identifier: "en_GB"),
      calendar: Calendar(identifier: .gregorian), timeZone: .gmt)
  }

  private func named(_ start: String) throws -> Drawn {
    try #require(Drawn.all.first { $0.name == start })
  }

  // MARK: Warnings

  /// What a card warns of is seen on the page without a tap.
  @Test(arguments: Drawn.all) func thePageWarnsOfWhatTheCardWarns(view: Drawn) {
    func kept(_ blocks: [Block]) -> Set<String> {
      Set(
        blocks.flatMap { block -> [String] in
          guard case .list(let list) = block else { return [] }
          return list.rows.filter { $0.keep == true }.map(\.title)
        })
    }
    let model = view.model()
    let compose = Compose(model)
    var seen = compose.top
    var next = 0
    while next < seen.count {
      if case .tabs(let tabs) = seen[next] {
        seen += model.blocks(tabs.tabs[model.openTab(tabs)].blocks)
      } else {
        seen += model.blocks(seen[next].inside)
      }
      next += 1
    }
    #expect(kept(compose.card.blocks).isSubset(of: kept(seen)), "\(view.name)")
  }

  @Test func aWarningStandsOverTabsUntilItsTabIsOpen() {
    let model = Drawn.id(4).model()
    #expect(Compose(model).top.map(\.id) == ["open", "parts"])
    #expect(Compose(model).columns.first.first?.id == "open")
    #expect(Compose(model).panel.wide.first?.id == "open")
    #expect(Compose(model).lead?.id == "map")
    model.set("parts", to: .string("costs"))
    #expect(Compose(model).top.map(\.id) == ["parts"])
  }

  // MARK: A day

  private func event(_ start: Double, _ end: Double?) -> CalendarWords.Event {
    CalendarWords.Event(
      id: nil, title: "Event", detail: nil, isPick: false, action: nil, start: start,
      end: end ?? start, hasEnd: end != nil)
  }

  /// Blocks are as long as their events. A short one takes free time below it, never the time of the next event and never
  /// the time that the view says is free.
  @Test(arguments: [CGFloat(1), 1.2]) func anEventIsAsLongAsItLasts(letter: CGFloat) {
    let events = [
      event(10, 10.5), event(11, 12.5), event(13, 13.25), event(13.25, 14), event(18, 18.5),
    ]
    let plan = DayPlan(events, free: 18.5, letter: letter)
    for (event, place) in zip(events, plan.places) {
      let own = CGFloat(event.end - event.start) * plan.hour
      let below = events.map(\.start).filter { $0 >= event.end }.min() ?? 18.5
      #expect(place.top + place.height <= CGFloat(below - Double(plan.from)) * plan.hour + 0.5)
      #expect(place.height >= own - KitSize.blockGap - 0.5)
      #expect(place.isGrown == (place.height > own))
      #expect(place.height >= KitSize.blockTight * letter - 0.5)
    }
    // A quarter of an hour makes every hour taller, so half an hour has room enough.
    #expect(plan.hour > KitSize.hour && plan.places.allSatisfy { !$0.isGrown })
  }

  @Test func aShortEventGrowsOnlyIntoFreeTime() {
    let events = [event(10, 10.5), event(11, 12.5), event(18, 18.5)]
    let plan = DayPlan(events, free: 18.5)
    #expect(plan.hour < KitSize.blockLeast * 2)
    #expect(plan.places.map(\.isGrown) == [true, false, false])
  }

  @Test func anEventWithoutAnEndClaimsNone() {
    let plan = DayPlan([event(9, nil), event(18, nil)], free: 18)
    #expect(plan.places.allSatisfy { !$0.isGrown && $0.height >= KitSize.blockTight })
    #expect(plan.hour == KitSize.hour)
  }

  /// The lower one of two at 9:00 could not be read or tapped.
  @Test func noEventCoversAnother() {
    func lanes(_ events: [CalendarWords.Event]) -> [[Int]] {
      DayPlan(events, free: nil).places.map { [$0.lane, $0.of] }
    }
    #expect(lanes([event(9, nil), event(9, nil)]) == [[0, 2], [1, 2]])
    #expect(lanes([event(9, nil), event(9, 10)]) == [[0, 2], [1, 2]])
    #expect(lanes([event(9, 10), event(9, nil)]) == [[0, 2], [1, 2]])
    // Two of them inside a long one.
    #expect(lanes([event(9, 12), event(10, nil), event(10, nil)]) == [[0, 3], [1, 3], [2, 3]])
    // One after the other needs no place beside it.
    #expect(lanes([event(9, nil), event(10, nil)]) == [[0, 1], [0, 1]])
    #expect(lanes([event(13, 13.25), event(13.25, 14)]) == [[0, 1], [0, 1]])
  }

  /// The next ones in the order of the day, however they were sent, and the rest in one line.
  @Test func aCardShowsTheNextOnesWithNoHole() throws {
    let today = Drawn.id(2)
    var view = today.view
    for index in view.blocks.indices {
      guard case .calendar(var calendar) = view.blocks[index] else { continue }
      calendar.events?.reverse()
      view.blocks[index] = .calendar(calendar)
    }
    for model in [today.model(), KitModel(view)] {
      let day = try #require(model.view.block("day"))
      let part = try #require(model.parts(of: day, in: .card, clock(today)).first)
      let rows = try #require(model.view.rows(of: day, state: model.standing))
      #expect(
        part.rows.map { rows[$0.index]["title"]?.text }
          == ["Stand-up", "Budget review", "Lunch with Noor"])
      #expect(part.more == "2 more: Dentist at 15:30, Pick up the print at 18:00")
    }
  }

  /// "1 more" takes the room of the row that it hides.
  @Test func oneRowIsNeverHidden() throws {
    let turns = try named("A wheel, as the kit answers it")
    let list = try #require(turns.model().view.block("turns"))
    let part = try #require(turns.model().parts(of: list, in: .card, clock(turns)).first)
    #expect(part.rows.count == 4 && part.more == nil)
    let five = try #require(Drawn.id(1).model().view.block("five"))
    #expect(Drawn.id(1).model().parts(of: five, in: .card, Drawn.clock)[0].rows.count == 3)
  }

  @Test func aMonthInACardEndsWithThisWeek() {
    let drawn = Drawn.id(3)
    func height(_ day: String) -> CGFloat {
      let card = KitCard(drawn.model(), bot: drawn.look) { _ in }
        .drawnStill(at: Drawn.clock.stamp(day).date ?? .now)
      return size(of: card, width: 334).height
    }
    let row = KitSize.cellInCard + KitSpace.cells
    #expect(abs(height("2027-03-31T09:00") - height("2027-03-11T09:00") - 3 * row) < 1)
    // A mark that is still to come keeps its row.
    #expect(height("2027-03-03T09:00") > height("2027-03-11T09:00") - 1)
  }

  // MARK: Charts

  @Test func theWordsOfAPointNeverLieOnTheLine() {
    let line = (0...10).map { CGPoint(x: CGFloat($0) * 30, y: 60 - CGFloat($0) * 5) }
    let place = ReadPlace(x: 290, y: 4, right: 300, lines: line)
    let top = place.top(120, 38)
    let bottom = top + 38
    #expect(place.left(120) == 180)
    #expect(line.filter { $0.x >= 180 }.allSatisfy { $0.y > bottom })
    #expect(ReadPlace(x: 20, y: 4, right: 300, lines: line).top(60, 38) == 4)
  }

  @Test(arguments: [11, 13, 25]) func hoursStandAtEvenDistances(count: Int) {
    let points = (0..<count).map {
      Drawn.clock.stamp(
        "2027-03-13T\(8 + $0 / 4 < 10 ? "0" : "")\(8 + $0 / 4):\($0 % 4 * 15 == 0 ? "00" : "\($0 % 4 * 15)")"
      )
    }
    let names = AxisNames(clock: Drawn.clock).names(points, isBars: false)
    let gaps = Set(zip(names, names.dropFirst()).map { $1.index - $0.index })
    #expect(names.count > 2 && gaps.count == 1)
    #expect(names.allSatisfy { $0.side == .start })
  }

  // MARK: Rows

  @Test func theValueAtTheRightIsTheOneOfTheOrder() throws {
    let pumps = Drawn.id(8)
    guard case .table(let table)? = pumps.model().view.block("pumps") else {
      return #expect(Bool(false))
    }
    let byFit = TableWords(table, Drawn.clock).row(table.rows[0], number: 1, isNarrow: true)
    #expect(byFit.score == 68 && byFit.end == nil)
    #expect(byFit.facts.first == "610 EUR a year")
    let byPrice = TableWords(table, Drawn.clock, sort: "price")
      .row(table.rows[0], number: 1, isNarrow: true)
    #expect(byPrice.end == "9,400 EUR" && byPrice.facts.first == "610 EUR a year")
    var plain = table
    plain.sort = nil
    let unsorted = TableWords(plain, Drawn.clock).row(table.rows[0], number: 1, isNarrow: true)
    #expect(unsorted.end == "610 EUR")
    // What does not stand at the right is said with its name.
    #expect(unsorted.facts.contains("68 fit") && unsorted.score == nil)
  }

  /// The table of a plain card, where the second column stands at the right and the third is the last with numbers.
  @Test func aCardDropsNoColumnWithoutAWord() {
    let names = ["Place", "Night", "Walk", "Breakfast"]
    let places = [
      ["Pension Alder", "\u{20AC}94", "6 min", "Yes"],
      ["Hotel Lantern", "\u{20AC}128", "2 min", "Yes"],
      ["The Old Mill", "\u{20AC}81", "19 min", "No"],
    ]
    let block = TableBlock(
      id: "t",
      columns: names.enumerated().map { place, name in
        Column(
          key: name, title: name, kind: [1, 2].contains(place) ? .number : .text,
          decides: place == 1 ? true : nil)
      },
      rows: places.map { cells in
        TableRow(
          cells: Dictionary(uniqueKeysWithValues: zip(names, cells).map { ($0, .string($1)) }))
      })
    let words = TableWords(block, Drawn.clock)
    for (row, cells) in zip(block.rows, places) {
      let said = words.row(row, number: nil, isNarrow: true)
      #expect(said.end == cells[1])
      #expect(said.detail?.contains(cells[2]) == true, "\(cells[2]) in \(said.detail ?? "")")
    }
  }

  /// The same number in another currency is another price.
  @Test func twentyDollarsAreNotTwentyEuros() throws {
    func table(_ unit: String) -> TableBlock {
      TableBlock(
        id: "t",
        columns: [
          Column(key: "n", title: "Name"),
          Column(key: "fee", title: "Fee", kind: .money, unit: unit),
          Column(key: "cost", title: "Cost", kind: .money, unit: "EUR"),
        ],
        rows: [TableRow(cells: ["n": .string("Visa"), "fee": .number(20), "cost": .number(20)])])
    }
    for isNarrow in [true, false] {
      func detail(_ unit: String) -> String? {
        let block = table(unit)
        return TableWords(block, Drawn.clock).row(block.rows[0], number: nil, isNarrow: isNarrow)
          .detail
      }
      #expect(detail("USD")?.contains("20 USD") == true)
      // A price without fees is the total, whichever way its currency is written.
      #expect(detail("EUR") == nil && detail("\u{20AC}") == nil)
    }
    let words = TableWords(table("USD"), Drawn.clock)
    let spoken = words.row(words.block.rows[0], number: nil, isNarrow: true).spoken(Drawn.clock)
    #expect(spoken.contains("20 USD") && spoken.contains("20 EUR"))
  }

  @Test func aWordThatAllRowsShareIsSaidOnce() {
    func row(_ end: String, _ note: String?) -> ListRowWords {
      var row = ListRowWords(title: "Row")
      (row.end, row.endNote) = (end, note)
      return row
    }
    let same = ListRowWords.saidOnce([[row("1", "peak"), row("2", "peak")]])
    #expect(same.word == "peak" && same.rows[0].allSatisfy { $0.endNote == nil })
    #expect(same.rows[0][0].spoken(Drawn.clock) == "Row. 1. peak")
    #expect(ListRowWords.saidOnce([[row("1", "Paid"), row("2", "Open")]]).word == nil)
    #expect(ListRowWords.saidOnce([[row("1", "26% of it"), row("2", "26% of it")]]).word == nil)
    #expect(ListRowWords.saidOnce([[row("1", "peak")]]).word == nil)
  }

  /// On the Mac a table too wide for its columns becomes rows, and no heading stands ready to say their word for them.
  @Test func aRowKeepsTheWordThatNoHeadingSays() throws {
    let block = TableBlock(
      id: "t", title: "Flats",
      columns: [
        Column(key: "n", title: "Name"), Column(key: "rent", title: "Rent", kind: .money),
        Column(key: "fit", title: "Fit", kind: .score),
      ],
      rows: [
        TableRow(id: "a", cells: ["n": .string("A"), "rent": .integer(900), "fit": .integer(80)]),
        TableRow(id: "b", cells: ["n": .string("B"), "rent": .integer(700), "fit": .integer(60)]),
      ], sort: "rent")
    let model = KitModel(
      KitView(id: "v", rev: 1, title: "Flats", lead: "t", blocks: [.table(block)]))
    let words = TableWords(
      block, Drawn.clock, model.parts(of: .table(block), in: .page, Drawn.clock))
    let (bare, said) = (
      words.rows(isNarrow: false, once: false), words.rows(isNarrow: false, once: true)
    )
    #expect(bare.word == nil && bare.rows.joined().allSatisfy { $0.endNote == "rent" })
    #expect(said.word == "rent" && said.rows.joined().allSatisfy { $0.endNote == nil })
  }

  // MARK: Entries

  @Test func anEntryThatIsThereIsOneLine() throws {
    let drawn = Drawn.id(3)
    let model = drawn.model()
    guard case .section(let form)? = model.view.block("form") else { return #expect(Bool(false)) }
    #expect(model.entry(form, Drawn.clock) == "6 of 10 · Short night, Stress")
    #expect(!model.openForms.contains("form"))
    model.apply(LocalOp(op: .reset, block: "form"))
    #expect(model.openForms.contains("form"))
    var view = drawn.view
    for index in (view.actions ?? []).indices { view.actions?[index].does.record?.row = nil }
    #expect(KitModel(view).entry(form, Drawn.clock) == nil)
  }

  @Test func theWordsOfAButtonWrap() {
    let pill = { (width: CGFloat) in
      size(
        of: KitPill(
          action: Action(id: "a", label: "Save the change to the entry", does: Does()), size: .large
        ).environment(KitModel(Drawn.id(1).view)), width: width, size: .accessibility5
      ).height
    }
    #expect(pill(120) > pill(2000) * 1.3)
  }
}
