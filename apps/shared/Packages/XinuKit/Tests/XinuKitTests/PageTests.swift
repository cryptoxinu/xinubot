import Foundation
import Testing
import XinuProtocol

@testable import XinuKit

@MainActor @Suite struct PageTests {
  @Test func movesStayLocalAndCannotChangeAPictureReference() throws {
    let photo = SketchItem(id: "a", kind: .picture, label: "First", x: 10, y: 20, picture: "one")
    let view = KitView(id: "page", rev: 1, title: "Plan", blocks: [], sketch: [photo])
    let model = KitModel(view)
    var moved = photo
    moved.x = 130
    moved.label = "Second"
    moved.picture = "two"
    model.edit(moved)
    let opened = KitModel(view, state: model.state)
    let after = opened.adjusted(photo)
    #expect(after.x == 100)
    #expect(after.label == "Second")
    #expect(after.picture == "one")
    #expect(opened.standing.isEmpty)
    opened.take(KitView(id: "page", rev: 2, title: "Plan", blocks: []))
    #expect(opened.state.isEmpty)
  }
  @Test func powersAndIndices() {
    #expect(Formula.typeset("x^2 + y_1") == "x² + y₁")
    #expect(Formula.typeset("10^12") == "10¹²")
    #expect(Formula.typeset("a^b") == "a^b")
  }
}

extension PageTests {
  @Test func pageCallsAreBoundedAndDeclareTheirWholeShape() throws {
    var calls = PageCalls()
    let now = ContinuousClock.now
    let get = Data(#"{"op":"get"}"#.utf8)
    for _ in 0..<10 { #expect(calls.take(get, now: now)?.op == .get) }
    #expect(calls.take(get, now: now) == nil)
    #expect(calls.take(get, now: now.advanced(by: .seconds(1))) != nil)
    calls = PageCalls()
    #expect(calls.take(Data(#"{"op":"link","url":"outside"}"#.utf8)) == nil)
    #expect(calls.take(Data(#"{"op":"size","height":999999}"#.utf8)) == nil)
    #expect(calls.take(Data(#"{"op":"unknown"}"#.utf8)) == nil)
    #expect(PageCalls.encode(["x": .string(String(repeating: "a", count: 65536))]) == nil)
    calls.closings = 3
    #expect(calls.take(Data(#"{"op":"field","name":"x"}"#.utf8)) == nil)
  }
}
