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
  @Test(.enabled(if: isMeasured), arguments: Drawn.all)
  func isLaidOutInATenthOfASecond(view: Drawn) {
    _ = size(of: view.drawn(.page), width: 353)
    let spots = Size.target == Size.touch ? [Spot.card, .page] : Spot.allCases
    for spot in spots {
      let model = view.model()
      let least = (0..<3).map { _ in
        time { _ = size(of: view.drawn(spot, model), width: spot.widths.last ?? 353) }
      }.min()!
      print("\(view.name) | \(spot) | \(Int(least.rounded())) ms")
      #expect(least < 100, "\(view.name), \(spot): \(least) ms")
    }
  }

  enum Rows: String, CaseIterable, Sendable { case list, table, timeline }

  /// Twice the rows take about twice as long, on any machine. A layout that measures its rows again for each of them,
  /// or a stack that asks its children twice at every level, takes four times as long and more.
  @Test(arguments: Rows.allCases) func twiceTheRowsTakeTwiceAsLong(kind: Rows) {
    let (few, many) = (Self.page(kind, rows: 40), Self.page(kind, rows: 80))
    // The first drawing also loads fonts and pictures.
    _ = size(of: few, width: 640)
    var (least, most, rounds) = (Double.infinity, Double.infinity, 0)
    // The least time of several is the one that nothing disturbed. A noisy machine gets more rounds, not more time.
    repeat {
      least = min(least, time { _ = size(of: few, width: 640) })
      most = min(most, time { _ = size(of: many, width: 640) })
      rounds += 1
    } while rounds < 3 || (rounds < 12 && most > least * 2.5)
    #expect(most <= least * 2.5, "\(kind.rawValue): \(least) ms, then \(most) ms")
  }

  private static func page(_ kind: Rows, rows: Int) -> some View {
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
    return KitPage(KitModel(view), bot: .app) { _ in }.drawnStill(at: .now)
  }

  private func time(_ work: () -> Void) -> Double {
    let began = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
    work()
    return Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - began) / 1_000_000
  }
}
