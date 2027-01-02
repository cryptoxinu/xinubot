import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// How long a view takes to be laid out. Both tests count the time that the processor gave to this thread.
@MainActor @Suite(.serialized) struct TimeTests {
  private nonisolated static let isMeasured =
    ProcessInfo.processInfo.environment["XINU_MEASURE_KIT"] == "1"

  /// The limit of the design, for a Mac or a phone of the owner's. A borrowed machine says nothing about it, so it runs
  /// only when it is asked for: `XINU_MEASURE_KIT=1 swift test --filter isLaidOutInATenthOfASecond`.
  @Test(
    .enabled(
      if: isMeasured, "a borrowed Mac says nothing; runs by hand: XINU_MEASURE_KIT=1 swift test"),
    arguments: Drawn.all)
  func isLaidOutInATenthOfASecond(view: Drawn) {
    _ = size(of: view.drawn(.page), width: 353)
    let spots = Size.target == Size.touch ? [Spot.card, .page] : Spot.allCases
    for spot in spots {
      let model = view.model()
      let least = (0..<3).map { _ in
        Self.time { _ = size(of: view.drawn(spot, model), width: spot.widths.last ?? 353) }
      }.min()!
      print("\(view.name) | \(spot) | \(Int(least.rounded())) ms")
      #expect(least < 100, "\(view.name), \(spot): \(least) ms")
    }
  }

  #if os(macOS)
    /// One letter into a field beside a table of 200 rows by 10 columns, until the window stands again.
    @Test(
      .enabled(
        if: isMeasured, "a borrowed Mac says nothing; runs by hand: XINU_MEASURE_KIT=1 swift test"))
    func aLetterIsDrawnWithinAFrame() throws {
      let letter = try letter(rows: 200)
      print("a letter | \((letter * 10).rounded() / 10) ms")
      #expect(letter < 16)
    }

    /// What nobody touched is not measured again for a letter, however long it is.
    @Test func aLetterBesideManyRowsIsALetterBesideFew() throws {
      let (few, many) = (try letter(rows: 4), try letter(rows: 200))
      #expect(many < few * 5, "\(few) ms beside 4 rows, \(many) ms beside 200")
    }

    /// The middle one of nine.
    private func letter(rows: Int) throws -> Double {
      let model = KitModel(try TrustTests.heavy(rows: rows))
      let page = ScrollView { KitPage(model, bot: .app) { _ in } }.frame(height: 900)
      let seen = Seen(page, width: 920, isRead: false)
      RunLoop.main.run(until: .now.addingTimeInterval(1))
      return (1...9).map { count in
        Self.time {
          model.set("f", to: .string(String(repeating: "a", count: count)))
          seen.host.layoutSubtreeIfNeeded()
          seen.window.displayIfNeeded()
          RunLoop.main.run(until: .now.addingTimeInterval(0.03))
        }
      }.sorted()[4]
    }

    /// Only what is near the screen of a long page is laid out.
    @Test(
      .enabled(
        if: isMeasured, "a borrowed Mac says nothing; runs by hand: XINU_MEASURE_KIT=1 swift test"),
      arguments: Rows.allCases)
    func twoHundredRowsOpenAtOnce(kind: Rows) {
      let page = { (rows: Int) in
        ScrollView { Self.page(kind, rows: rows, isPicture: false) }.frame(height: 900)
      }
      _ = Seen(page(3), width: 640, isRead: false)
      let least =
        (0..<3).map { _ in
          Self.time { _ = Seen(page(kind == .timeline ? 60 : 200), width: 640, isRead: false) }
        }.min() ?? 0
      print("\(kind) | \(least.rounded()) ms")
      #expect(least < 100, "\(kind.rawValue): \(least) ms")
    }
  #endif

  /// Twelve rows from the year 1000 to 9999 under ten rules: how long a stay is says nothing about the work. A build
  /// for tests is many times slower than the app, so there it is only held to what twelve short stays take.
  @Test func agesAreCountedAtOnce() {
    let (ages, days) = Self.stay("1000-01-01", "9999-12-31")
    #expect(days == [3_287_181, 3_287_182])
    let (week, few) = Self.stay("2027-03-12", "2027-03-15")
    #expect(few == [3, 4])
    print("ages | \(ages) ms, a week \(week) ms")
    #expect(ages < (Self.isMeasured ? 50 : week * 3), "\(ages) ms, and \(week) ms for a few days")
  }

  /// The least time of four, and the nights and the days.
  private static func stay(_ at: String, _ until: String) -> (least: Double, results: [Double?]) {
    let row = ListRow(title: "x", at: at, until: until)
    let stats = (0..<10).map { index in
      Block.stat(
        StatBlock(
          id: "s\(index)", label: "Days",
          value: .worked(
            Worked(rule: index.isMultiple(of: 2) ? .nights : .days, of: RowsRef(block: "rows")))))
    }
    let view = KitView(
      id: "vw_01JZ0000000000000000000097", rev: 1, title: "Ages",
      blocks: stats + [.list(ListBlock(id: "rows", rows: Array(repeating: row, count: 12)))])
    var results: [Double?] = []
    let least = (0..<4).map { _ in
      Self.time {
        results = Rules.derive(view, state: [:]).view.blocks.map { block in
          if case .stat(let stat) = block { stat.value.number } else { nil }
        }
      }
    }.min()!
    return (least, Array(results.prefix(2)))
  }

  enum Rows: String, CaseIterable, Sendable { case list, table, timeline }

  /// Twice the rows take about twice as long, on any machine. A layout that measures its rows again for each of them,
  /// or a stack that asks its children twice at every level, takes four times as long and more.
  @Test(arguments: Rows.allCases) func twiceTheRowsTakeTwiceAsLong(kind: Rows) {
    let (few, many) = (Self.page(kind, rows: 40), Self.page(kind, rows: 80))
    // Warm both layouts. SwiftUI does not expose the number of measurements it makes inside
    // a stack. Compare adjacent drawings, alternating which goes first, on this thread only.
    _ = size(of: few, width: 640)
    _ = size(of: many, width: 640)
    func draw(_ page: some View) -> Double { Self.time { _ = size(of: page, width: 640) } }
    let ratios = (0..<7).map { round in
      if round.isMultiple(of: 2) {
        let small = draw(few)
        return draw(many) / small
      }
      let large = draw(many)
      return large / draw(few)
    }.sorted()
    #expect(ratios[ratios.count / 2] <= 2.5, "\(kind.rawValue): \(ratios)")
  }

  private static func page(_ kind: Rows, rows: Int, isPicture: Bool = true) -> some View {
    let numbers = 0..<rows
    let block: Block =
      switch kind {
      case .list:
        .list(
          ListBlock(
            id: "rows",
            rows: numbers.map {
              ListRow(id: "r\($0)", title: "Row \($0)", detail: "What it is", end: .text("€\($0)"))
            }))
      case .table:
        .table(
          TableBlock(
            id: "rows",
            columns: [
              Column(key: "name", title: "Name"),
              Column(key: "price", title: "Price", kind: .number),
              Column(key: "total", title: "Total", kind: .number, decides: true),
            ],
            rows: numbers.map {
              TableRow(
                id: "r\($0)",
                cells: [
                  "name": .string("Row \($0)"), "price": .integer(Int64($0)),
                  "total": .integer(Int64($0 * 2)),
                ])
            }))
      case .timeline:
        .timeline(
          TimelineBlock(
            id: "rows",
            events: numbers.map {
              TimelineEvent(id: "r\($0)", title: "Event \($0)", detail: "Where it is")
            }))
      }
    let view = KitView(
      id: "vw_01JZ0000000000000000000098", rev: 1, title: "Rows", lead: "rows", blocks: [block])
    return KitPage(KitModel(view), bot: .app) { _ in }.environment(\.kitIsPicture, isPicture)
      .drawnStill(at: .now)
  }

  private static func time(_ work: () -> Void) -> Double {
    let began = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
    work()
    return Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - began) / 1_000_000
  }
}
