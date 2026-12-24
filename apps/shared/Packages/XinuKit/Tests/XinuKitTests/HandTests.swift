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
  #endif
}
