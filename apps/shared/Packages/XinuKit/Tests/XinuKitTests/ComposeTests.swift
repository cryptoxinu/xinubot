import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// `view.compose`: every drawn view stands in every place, at every width and text size, and nothing of it is pushed out.
@MainActor @Suite(.serialized) struct ComposeTests {
  static let sizes: [DynamicTypeSize] = [.xSmall, .large, .xxxLarge, .accessibility5]

  @Test func allThirteenAreHere() {
    #expect(Drawn.all.count == 16)
  }

  /// What is said whole is laid out at its own width, so a part that did not fit would make the view wider.
  @Test(arguments: Drawn.all, Spot.allCases) func nothingIsPushedOut(view: Drawn, spot: Spot) {
    for width in spot.widths {
      for size in Self.sizes {
        let found = XinuKitTests.size(of: view.drawn(spot), width: width, size: size)
        #expect(found.width <= width + 0.5, "\(view.name), \(spot), \(width), \(size)")
        #expect(found.height > 40, "\(view.name), \(spot), \(width), \(size)")
      }
    }
  }

  @Test(arguments: Drawn.all) func oneLeads(view: Drawn) throws {
    let compose = Compose(view.model())
    let lead = try #require(compose.lead)
    #expect(lead.id == view.view.lead)
    let card = compose.card
    // The strip of days is the way to the day that leads, and stands over it.
    let first = card.blocks.first { block in
      if case .calendar(let calendar) = block { calendar.kind != .week } else { true }
    }
    #expect((card.picture ?? first)?.id == lead.id)
    #expect(card.blocks.count { $0.id == lead.id } + (card.picture == nil ? 0 : 1) == 1)
    #expect(card.foot.count <= 2)
    for columns in [compose.columns, compose.panel] {
      let all = (columns.wide + columns.first + columns.second).map(\.id)
      #expect(all.count == Set(all).count)
      #expect(Set(all) == Set(compose.top.map(\.id)))
    }
  }

  /// Beside the talk there is little width: no picture and no row with a line of its own is made narrow.
  @Test(arguments: Drawn.all) func thePanelKeepsPicturesWide(view: Drawn) {
    for block in Compose(view.model()).panel.first + Compose(view.model()).panel.second {
      switch block {
      case .chart, .calendar, .media: Issue.record("\(block.id) is in a narrow column")
      case .list(let list):
        #expect(list.rows.allSatisfy { $0.spark == nil })
        #expect(list.rows.allSatisfy { ($0.detail?.count ?? 0) <= Compose.wordsInHalf })
      default: break
      }
    }
  }

  @Test func figuresSideBySideAreNeverBroken() {
    #expect(EvenColumns.widths([40, 60, 50], in: 324, gap: 12) == [100, 100, 100])
    #expect(EvenColumns.widths([160, 40, 40], in: 324, gap: 12) == [180, 60, 60])
    #expect(EvenColumns.widths([160, 90, 90], in: 324, gap: 12) == nil)
  }

  @Test(arguments: Drawn.all) func atMostOneActIsBlack(view: Drawn) {
    var sent = view.view
    for index in (sent.actions ?? []).indices { sent.actions?[index].role = .main }
    #expect(Compose(KitModel(sent)).foot.count { $0.role == .main } <= 1)
  }

  @Test func anEventSaysWhenItEnds() {
    let clock = Clock(
      now: .now, locale: Locale(identifier: "en_GB"), calendar: Calendar(identifier: .gregorian),
      timeZone: .gmt)
    let events = [
      TimelineEvent(
        at: "2027-05-03T14:05", until: "2027-05-03T16:25", title: "Oslo → Lisbon", detail: "4C"),
      TimelineEvent(at: "2027-05-03", until: "2027-05-07", title: "Pension Alder"),
      TimelineEvent(at: "2027-05-04T09:00", title: "Tram"),
    ]
    let details = EventWords.all(events, current: nil, clock).map(\.detail)
    #expect(details == ["Until 16:25 · 4C", "Until 7 May", nil])
  }

  /// Measured in the time the processor gave to it, so that a busy machine does not fail it.
  @Test(arguments: Drawn.all) func isLaidOutInATenthOfASecond(view: Drawn) {
    _ = size(of: view.drawn(.page), width: 353)
    let spots = Size.target == Size.touch ? [Spot.card, .page] : Spot.allCases
    for spot in spots {
      let model = view.model()
      let least =
        (0..<3).map { _ in
          let began = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
          _ = size(of: view.drawn(spot, model), width: spot.widths.last ?? 353)
          return Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - began) / 1_000_000
        }.min() ?? 0
      #expect(least < 100, "\(view.name), \(spot): \(least) ms")
    }
  }

  /// A block that this app has no drawing for says so, and everything around it stays.
  @Test func anOlderAppShowsTheRest() throws {
    let newer = """
      {"v":1,"id":"vw_01JZ0000000000000000000099","rev":1,"title":"New","lead":"n",
       "blocks":[{"type":"stat","id":"n","value":3},{"type":"hologram","id":"h","of":"tomorrow"}]}
      """
    let view = try JSONDecoder().decode(KitView.self, from: Data(newer.utf8))
    let compose = Compose(KitModel(view))
    #expect(compose.top.count == 2)
    guard case .unknown = compose.top[1] else {
      Issue.record("a block of a newer app was read as one of this")
      return
    }
    let bare = KitView(
      id: view.id, rev: 1, title: "New", lead: "n", blocks: [view.blocks[0]])
    let page = { (view: KitView) in
      size(of: KitPage(KitModel(view), bot: .app) { _ in }.drawnStill(at: .now), width: 353).height
    }
    #expect(page(view) > page(bare) + 20)
  }
}
