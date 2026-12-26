import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// Sums that stand on sums. A bot sends them in a few KB, so what the app does with them is bounded by their size.
@MainActor @Suite struct PartsTests {
  /// How the sums of a table stand on one another. The column 0 holds numbers.
  enum Shape: CaseIterable {
    case twelveTimes, allBefore, eachOther

    /// What the sum at a place is of.
    func of(_ place: Int) -> [Int] {
      switch self {
      case .twelveTimes: Array(repeating: place - 1, count: 12)
      case .allBefore: Array(0..<place)
      case .eachOther: (1...10).filter { $0 != place }
      }
    }
  }

  private func view(_ shape: Shape, rows: Int) throws -> KitView {
    let sums = (1...10).map { place in
      let of = shape.of(place).map { "\"c\($0)\"" }.joined(separator: ",")
      return #"{"key":"c\#(place)","title":"Sum \#(place)","kind":"sum","of":[\#(of)]}"#
    }
    let columns = [#"{"key":"c0","title":"Price","kind":"number"}"#] + sums
    let row = #"{"cells":{"c0":0,"c1":5}}"#
    return try TrustTests.view(
      """
      {"type":"table","id":"t","sort":"c10","total":["c10"],
       "columns":[\(columns.joined(separator: ","))],
       "rows":[\(repeatElement(row, count: rows).joined(separator: ","))]}
      """)
  }

  @Test(arguments: Shape.allCases) func eachColumnIsWorkedOutOnceForARow(shape: Shape) throws {
    let view = try view(shape, rows: 200)
    guard case .table(let table)? = view.block("t") else { return #expect(Bool(false)) }
    var lacks = Lacks(table).of(table.rows[0].cells)
    for column in table.columns { _ = lacks.isPart(column.key) }
    for column in table.columns { _ = lacks.lacked(column.key) }
    // Each name in an `of` once, and one question for each column and for each sum.
    let names = table.columns.reduce(0) { $0 + ($1.of?.count ?? 0) }
    #expect(lacks.steps <= names + 2 * table.columns.count, "\(lacks.steps) steps")

    let clock = Clock(
      now: .init(timeIntervalSince1970: 1_804_757_880), locale: Locale(identifier: "en_GB"),
      calendar: Calendar(identifier: .gregorian), timeZone: .gmt)
    let began = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
    let model = KitModel(view)
    let parts = model.parts(of: .table(table), in: .page, clock)
    _ = TableWords(table, clock, parts).rows(isNarrow: true, once: false)
    let took = Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - began) / 1_000_000
    // Far more than it takes on a slow machine, and far less than going through every path.
    #expect(took < 5000, "\(took) ms")
  }

  @Test func aColumnThatIsNamedTwiceIsAddedOnce() throws {
    let view = try TrustTests.view(
      """
      {"type":"table","id":"t","columns":[{"key":"n","title":"Name"},
       {"key":"price","title":"Price","kind":"number"},{"key":"fees","title":"Fees","kind":"number"},
       {"key":"total","title":"Total","kind":"sum","of":["price","fees","price","fees"]}],
       "rows":[{"cells":{"n":"a","price":10,"fees":2}},{"cells":{"n":"b","price":10}}]}
      """)
    guard case .table(let table)? = KitModel(view).view.block("t")
    else { return #expect(Bool(false)) }
    #expect(table.rows.map { $0.cells["total"]?.double } == [12, 10])
    #expect(
      table.rows.map { Rules.sayLack(table, $0.cells, ["total"]) } == [nil, "fees not known"])
  }
}
