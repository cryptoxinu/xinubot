import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// What a finger, a key and a voice reach.
@MainActor @Suite struct HandTests {
  /// A scroll that begins on a slider is a scroll to its end.
  @Test func aScrollChangesNoSlider() {
    let isTouch = Size.target == Size.touch
    let down = Pull.undecided.next(CGSize(width: 4, height: 11))
    #expect(down == (isTouch ? .other : .sideways))
    if isTouch { #expect(down.next(CGSize(width: 90, height: 11)) == .other) }
    let along = Pull.undecided.next(CGSize(width: -11, height: 4))
    #expect(along == .sideways)
    #expect(along.next(CGSize(width: -11, height: 200)) == .sideways)
  }

  /// Three words of which one is long: together they fit, though not each in a third.
  @Test func theWordsOfASegmentShareTheirRow() {
    #expect(Evenly.widths([30, 40, 20], in: 150) == [50, 50, 50])
    #expect(Evenly.widths([10, 100, 20], in: 150) == [25, 100, 25])
    #expect(Evenly.widths([10, 60, 70], in: 150) == [20, 60, 70])
  }

  #if os(macOS)
    @Test func aTreeInLargeLettersStillOffersSwapsAndTheWayBack() {
      let tree = TreeBlock(
        id: "t", kind: .chain,
        nodes: [TreeNode(id: "a", title: "Oak", to: "b"), TreeNode(id: "b", title: "Elm")])
      let model = KitModel(KitView(id: "v", rev: 1, title: "Walk", blocks: [.tree(tree)]))
      func read() -> [Seen.Part] {
        Seen(
          KitPage(model, bot: .app) { _ in }.drawnStill(at: .now).dynamicTypeSize(.accessibility2),
          width: 520
        ).parts
      }
      let before = read()
      let swap = KitWords.swap(with: "Elm")
      let heard = before.map { "\($0.role) \($0.words) \($0.actions)" }
      #expect(before.contains { $0.words.contains("Oak") && $0.actions.contains(swap) }, "\(heard)")
      let back = KitWords.swap(with: "Oak")
      // Oak also names Elm as the next step. Elm must have its own action.
      #expect(
        before.contains {
          $0.words.contains("Elm") && !$0.words.contains("Oak") && $0.actions.contains(back)
        }, "\(heard)")
      let reset = String(localized: QuietAction.Act.putBack.words)
      #expect(!before.contains { $0.words.contains(reset) })
      model.arrange("t", as: ["b", "a"])
      #expect(read().contains { $0.words.contains(reset) })
    }

    @Test(arguments: [KitForm.card, .page])
    func aStopWithoutAPinIsReadOnceInItsPlace(form: KitForm) throws {
      let map = MapBlock(
        id: "m",
        stops: [
          Stop(title: "Pier", lat: 1, lon: 1),
          Stop(title: "Lunch", place: "By the bridge", at: "12:30", state: .now),
          Stop(title: "Park", lat: 1.01, lon: 1.01),
        ], route: true)
      let view = KitView(
        id: "v", rev: 1, title: "Walk", blocks: [.map(map)],
        fixed: [FixedNote(kind: .untrusted, text: "Not checked")])
      let model = KitModel(view)
      let block = try #require(model.view.block("m"))
      let words = Seen(
        BlockView(block: block).environment(model).environment(\.kitForm, form)
          .environment(\.locale, Drawn.clock.locale).drawnStill(at: .now), width: 334
      ).parts.map(\.words)
      let stops = words.filter { line in map.stops.contains { line.contains($0.title) } }
      try #require(stops.count == map.stops.count)
      for (place, stop) in map.stops.enumerated() {
        #expect(stops[place].contains(stop.title))
        #expect(stops[place].contains(KitWords.place(place + 1, of: map.stops.count)))
      }
      #expect(stops[1].contains(KitWords.state(.now)) && stops[1].contains("By the bridge"))
      #expect(stops[1].contains("12:30"))
      #expect(words.contains { $0.contains(KitWords.showMap) })
    }

    /// The thumb comes to where the pointer is, also where a line runs from right to left.
    @Test(arguments: [LayoutDirection.leftToRight, .rightToLeft])
    func aSliderFollowsThePointer(way: LayoutDirection) throws {
      let model = KitModel(
        try TrustTests.view(
          #"{"type":"slider","id":"s","label":"Much","min":0,"max":100,"value":50}"#))
      let seen = Seen(
        KitPage(model, bot: .app) { _ in }.environment(\.layoutDirection, way), width: 500)
      let part = try #require(seen.parts.first { $0.words.contains("Much") })
      seen.click(CGPoint(x: part.frame.minX + part.frame.width / 4, y: part.frame.minY + 15))
      let value = try #require(model.state["s"]?.double, "\(part)")
      #expect(abs(value - (way == .leftToRight ? 25 : 75)) < 3, "\(value)")
    }

    @Test(arguments: [LayoutDirection.leftToRight, .rightToLeft])
    func theLineBetweenTwoPicturesFollowsThePointer(way: LayoutDirection) throws {
      let blob = String(repeating: "a", count: 64)
      let model = KitModel(
        try TrustTests.view(
          "{\"type\":\"media\",\"id\":\"m\",\"kind\":\"before_after\",\"pictures\":[{\"blob\":\"\(blob)\",\"alt\":\"Old\"},{\"blob\":\"\(blob)\",\"alt\":\"New\"}]}"
        ))
      let seen = Seen(
        KitPage(model, bot: .app) { _ in }.environment(\.layoutDirection, way), width: 500)
      let part = try #require(seen.parts.first { $0.words.contains("Old") })
      seen.click(CGPoint(x: part.frame.minX + part.frame.width / 4, y: part.frame.midY))
      let after = try #require(seen.parts.first { $0.words.contains("Old") }).words
      #expect(after != part.words)
      #expect(after.contains(way == .leftToRight ? "75" : "25"), "\(after)")
    }

    @Test func aRowOfATableIsAButtonAndItsCellsSayTheirColumn() throws {
      let view = try TrustTests.view(
        """
        {"type":"table","id":"t","title":"Flights","total":["cost"],
         "columns":[{"key":"n","title":"Name"},{"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
         "rows":[{"id":"a","action":"o","cells":{"n":"Larkwing","cost":212}},
          {"id":"b","cells":{"n":"Marlin"}}]}
        """, #","actions":[{"id":"o","label":"Open the flight","does":{"ask":"x"}}]"#)
      let read = Seen(
        KitPage(KitModel(view), bot: .app) { _ in }.drawnStill(at: .now), width: 620
      ).parts
      let said = read.map { "\($0.role) \($0.words)" }
      #expect(
        read.contains { $0.role == "AXButton" && $0.words.contains("Larkwing") }, "\(said)")
      #expect(!read.contains { $0.role == "AXButton" && $0.words.contains("Marlin") })
      for cell in ["Cost: 212 EUR", "Cost: not known"] {
        #expect(read.contains { $0.words.contains(cell) }, "\(said)")
      }
    }

    /// A long table is not laid out as a whole, and still its columns are columns: heads, cells and sums end together.
    @Test func theColumnsOfALongTableStandUnderTheirHeads() throws {
      let rows = (0..<60).map {
        #"{"id":"r\#($0)","cells":{"n":"Row \#($0)","tax":\#($0),"cost":\#($0 == 7 ? 1_234_567 : $0 * 9)}}"#
      }
      let view = try TrustTests.view(
        """
        {"type":"table","id":"t","title":"Bills","total":["cost"],
         "columns":[{"key":"n","title":"Name"},{"key":"tax","title":"Tax","kind":"number"},
          {"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
         "rows":[\(rows.joined(separator: ","))]}
        """)
      let page = KitPage(KitModel(view), bot: .app) { _ in }.environment(\.kitIsPicture, false)
      let parts = Seen(ScrollView { page.drawnStill(at: .now) }.frame(height: 900), width: 640)
        .parts
      for (head, cell) in [("Tax", "Tax: "), ("Cost, EUR", "Cost: ")] {
        let end = try #require(parts.first { $0.words == head }).frame.maxX
        let cells = parts.filter { $0.words.hasPrefix(cell) }
        #expect(cells.count > 9 && cells.count < 60, "\(cells.count)")
        #expect(cells.allSatisfy { abs($0.frame.maxX - end) < 1 }, "\(cells.map(\.frame))")
      }
    }
  #endif
}
