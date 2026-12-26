import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// `view.compose`: every drawn view stands in every place, at every width and text size, and nothing of it is pushed out.
@MainActor @Suite(.serialized) struct ComposeTests {
  nonisolated static let sizes: [DynamicTypeSize] = [.xSmall, .large, .xxxLarge, .accessibility5]

  @Test func allThirteenAreHere() {
    #expect(Drawn.all.count == 17)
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

  /// A block that this app has no drawing for shows its words as a list, and one without words is not there.
  @Test func anOlderAppShowsTheWords() throws {
    let newer = """
      {"v":1,"id":"vw_01JZ0000000000000000000099","rev":1,"title":"New","lead":"h",
       "blocks":[{"type":"section","id":"s","title":"Over nothing","blocks":["h"]},
       {"type":"hologram","id":"h","of":"tomorrow"},{"type":"stat","id":"n","value":3},
       {"type":"shelf","id":"b","title":"Books","books":[{"title":"Emma","detail":"Austen"},{"name":"Dune"}]}]}
      """
    let compose = Compose(
      KitModel(try JSONDecoder().decode(KitView.self, from: Data(newer.utf8))))
    #expect(compose.top.map(\.id) == ["n", "b"])
    #expect(compose.lead?.id == "n")
    guard case .list(let books)? = compose.top.last else { return #expect(Bool(false)) }
    #expect(books.title == "Books" && books.rows.map(\.title) == ["Emma", "Dune"])
    #expect(books.rows.map(\.detail) == ["Austen", nil])
  }

  /// The words of a drawing, for the largest letters, for "Copy" and for a tile.
  @Test func aDrawingHasItsWordsAsAList() throws {
    func list(_ number: Int, _ id: BlockId) throws -> ListBlock {
      try #require(Drawn.id(number).model().view.block(id)?.asList)
    }
    let room = try list(5, "room")
    let stops = try list(4, "map").rows
    #expect(stops.map(\.title).prefix(2) == ["Airport", "Rondo"])
    #expect(stops.map(\.state).prefix(3) == [.done, .now, nil])
    #expect(room.rows.count == 8 && room.detail(room.rows[1]) == "Kim has the birthday")
    #expect(try list(6, "tiers").rows.map(\.group).prefix(3) == ["S", "S", "A"])
    #expect(try list(7, "fold").rows.map(\.title) == ["until the third fold"])
    let cup = Drawn.all.lazy.map { $0.model().view }.compactMap { $0.block("cup") }.first
    let pairs = try #require(cup?.asList)
    #expect(pairs.rows.first?.title == "Kim – Tam" && pairs.rows.first?.end == .text("3 – 1"))
    #expect(pairs.detail(pairs.rows[5]) == "Today at 12:30 · The next match")
    let timers = [(720, "12 min"), (4500, "1 h 15"), (45, "45 s")]
    for (seconds, said) in timers {
      let list = TimerBlock(id: "t", label: "Eggs", seconds: seconds).plain
      #expect(list.rows[0].end?.amount(unit: list.unit, Drawn.clock) == said)
    }
  }

  /// What is drawn stays what it is. A map with one place is no map, and its words are there.
  @Test func onlyWhatCannotBeDrawnBecomesAList() {
    let kept = [(4, "map"), (5, "room"), (6, "tiers"), (7, "fold")]
    for (number, id) in kept {
      let drawn = Drawn.id(number)
      #expect(drawn.model().view.block(id) == drawn.view.block(id), "\(id)")
    }
    let map = MapBlock(
      id: "m", stops: [Stop(title: "Here", lat: 1, lon: 1), Stop(title: "Somewhere")])
    guard case .list(let list)? = Block.map(map).inPlainWords else {
      return #expect(Bool(false))
    }
    #expect(list.rows.map(\.title) == ["Here", "Somewhere"])
    #expect(Block.board(BoardBlock(id: "b", lanes: [])).inPlainWords == nil)
  }

  /// The host names a part that the apps do not draw. Its sentence is an apology, so it goes; a fault stays.
  @Test func noScreenSaysNotYet() {
    func left(_ was: String, _ why: LeftOutBlock.Why) -> Block? {
      Block.leftOut(LeftOutBlock(id: "x", was: was, why: why, text: "One part")).inPlainWords
    }
    #expect(left("map", .notYet) == nil)
    #expect(left("map", .fault) != nil && left("list", .notYet) != nil)
  }

  /// But for a view that would be empty without it: a title over nothing says less than the apology.
  @Test(arguments: [
    #"{"type":"drawing","id":"d","shapes":[{"kind":"rect","x":0,"y":0}]}"#,
    #"{"type":"drawing","id":"d","title":"Plan","shapes":[{"kind":"rect","x":0,"y":0}]}"#,
    #"{"type":"hologram","id":"h"}"#,
    #"{"type":"section","id":"s","title":"All","blocks":["d"]},{"type":"drawing","id":"d","shapes":[{"kind":"line","x":0,"y":0}]}"#,
    #"{"type":"left_out","id":"d","was":"drawing","why":"not_yet","text":"The plan can’t be shown here yet."}"#,
  ]) func aViewOfWhatIsNotDrawnIsNotEmpty(_ blocks: String) throws {
    let model = KitModel(try TrustTests.view(blocks))
    guard case .leftOut(let said)? = model.view.blocks.first else {
      return #expect(Bool(false), "\(model.view.blocks)")
    }
    let host = blocks.contains("left_out")
    #expect(said.text == (host ? "The plan can’t be shown here yet." : KitWords.notYet))
    #expect(Compose(model).card.blocks == model.view.blocks && Compose(model).start == nil)
    // A line, a card that is higher than its head, and a page that has a height at all.
    let bare = KitModel(KitView(id: model.view.id, rev: 1, title: model.view.title, blocks: []))
    func height(_ view: some View) -> CGFloat {
      size(of: view.drawnStill(at: .now), width: 353).height
    }
    #expect(height(KitPage(model, bot: .app) { _ in }) >= 20)
    #expect(
      height(KitCard(model, bot: .app) { _ in }) >= height(KitCard(bare, bot: .app) { _ in }) + 20)
  }

  /// A slider draws what follows close to its line, and nothing follows here but the edge.
  @Test func aKnobKeepsClearOfTheEdge() throws {
    let slider =
      #"{"type":"slider","id":"s","label":"Price","min":0,"max":10,"value":5}"#
    let words = #"{"type":"text","id":"t","text":"One line."}"#
    let height = { (blocks: String) in
      let model = KitModel(try TrustTests.view(blocks, #","actions":[]"#))
      return size(
        of: KitCard(model, bot: .app) { _ in }.drawnStill(at: .now), width: 353
      ).height
    }
    let (last, first) = (try height("\(words),\(slider)"), try height("\(slider),\(words)"))
    #expect(
      abs(last - first + KitSpace.slider) < 1, "\(last) pt, and \(first) with the words below")
  }
}
