import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// A view that the owner keeps: small, as a tile on Home, and on a page that they made simpler.
@MainActor @Suite struct TileTests {
  private let clock = Clock(
    now: Drawn.clock.stamp("2027-05-03T09:00").date ?? .now, locale: Locale(identifier: "en_GB"),
    calendar: Calendar(identifier: .gregorian), timeZone: .gmt)

  private func says(_ blocks: Block...) -> [String?]? {
    let view = KitView(id: "vw_01JZ0000000000000000000099", rev: 1, title: "Any", blocks: blocks)
    return LeadWords(KitModel(view), clock).map { [$0.lead, $0.line] }
  }

  @Test(arguments: Drawn.all) func everyViewSaysSomethingAtAGlance(view: Drawn) {
    let clock = Clock(
      now: view.date, locale: Locale(identifier: "en_GB"),
      calendar: Calendar(identifier: .gregorian), timeZone: .gmt)
    // The quiz asks its question when it is opened.
    let words = LeadWords(view.model(), clock)
    #expect(words?.lead.isEmpty == false || view.name.lowercased().contains("quiz"))
    #expect(words?.line?.isEmpty != true)
  }

  @Test func aNumberSaysWhatItIsOf() {
    #expect(
      says(.stat(StatBlock(id: "t", label: "Your time", value: .number(2), unit: "weekends")))
        == ["2 weekends", "Your time"])
  }

  /// What is done is no news.
  @Test func aListSaysWhatIsStillToDo() {
    #expect(
      says(
        .list(
          ListBlock(
            id: "l",
            rows: [
              XinuProtocol.ListRow(id: "a", title: "Paint", state: .done),
              XinuProtocol.ListRow(id: "b", title: "Shelf", end: .text("Friday")),
            ]))) == ["Shelf", "Friday"])
  }

  @Test func aPlanSaysWhatComesNext() {
    let events = [
      TimelineEvent(at: "2027-05-03T08:00", title: "Breakfast"),
      TimelineEvent(at: "2027-05-04T14:30", title: "Boat"),
    ]
    #expect(
      says(.timeline(TimelineBlock(id: "p", events: events))) == ["Boat", "Tomorrow 14:30"])
    #expect(
      says(.timeline(TimelineBlock(id: "p", events: [events[1], events[0]])))?.first == "Boat")
  }

  @Test func aPictureGivesWayToTheNextWords() {
    #expect(says(.text(ProseBlock(id: "w", text: "All is quiet"))) == ["All is quiet", nil])
    // The picture of the hallway leads, and has no words.
    let words = LeadWords(Drawn.id(11).model(), clock)
    #expect(words?.line == "Paint and shelf")
  }

  @Test func nothingIsSaidWhileTheBotIsAtWork() {
    let model = Drawn.id(1).model()
    model.freshness = .waiting(nil)
    #expect(LeadWords(model, clock) == nil)
  }

  @Test(arguments: ComposeTests.sizes) func aTileIsAsWideAsTheOthers(_ size: DynamicTypeSize) {
    let long = "Everything that is still to be paid for the kitchen, and by when"
    let drawn = [Drawn.id(1), Drawn.id(8), Drawn.id(4)].map { one in
      XinuKitTests.size(
        of: KitTile(long, bot: one.look, model: one.model()).drawnStill(at: one.date), width: 800,
        size: size)
    }
    let empty = XinuKitTests.size(
      of: KitTile("A", bot: Drawn.id(1).look, model: nil), width: 800, size: size)
    for one in drawn + [empty] {
      #expect(abs(one.width - empty.width) < 0.5)
      #expect(one.width <= KitSize.tile.width * KitSize.tileMost + 0.5)
      #expect(one.height >= KitSize.tile.height - 0.5)
    }
  }

  // MARK: Simpler

  @Test(arguments: Drawn.all) func aSimplePageShowsWhatTheCardShows(view: Drawn) {
    let model = view.model()
    let (all, short) = (Compose(model), Compose(model, isShort: true))
    let ids = { (compose: Compose) in Set(compose.top.map(\.id)) }
    #expect(ids(short).isSubset(of: Set(view.view.blocks.map(\.id))))
    #expect(short.lead?.id == all.lead?.id, "what leads stays")
    #expect(all.hasRest == !ids(all).isSubset(of: ids(short)))
    // A warning is never put away.
    for block in view.view.blocks {
      if case .text(let text) = block, text.kind == .warning, ids(all).contains(text.id) {
        #expect(ids(short).contains(text.id))
      }
    }
  }

  @Test func theFormOfTheHeadachesIsTheRest() {
    var view = Drawn.id(3).view
    let whole = XinuKitTests.size(of: page(view), width: 353).height
    view.simple = true
    #expect(XinuKitTests.size(of: page(view), width: 353).height < whole - 100)
  }

  private func page(_ view: KitView) -> some View {
    KitPage(KitModel(view), bot: Drawn.id(3).look) { _ in }.drawnStill(at: Drawn.id(3).date)
  }

  // MARK: Pictures

  @Test func tilesBesideEachOther() {
    let tiles = HStack(alignment: .top, spacing: Space.s) {
      ForEach([1, 8, 17], id: \.self) { number in
        let one = Drawn.id(number)
        KitTile(one.view.title, bot: one.look, model: one.model()).drawnStill(at: one.date)
      }
    }
    .padding(Space.page)
    for problem in LookPicture.check(tiles, "tiles", width: 520) { Issue.record("\(problem)") }
  }

  @Test func aPageThatWasMadeSimpler() {
    var view = Drawn.id(3).view
    view.simple = true
    let width: CGFloat = Size.target == Size.touch ? 353 : 620
    let drawn = page(view).background(Tint.canvas)
    for problem in LookPicture.check(drawn, "page-simple", width: width) {
      Issue.record("\(problem)")
    }
  }
}
