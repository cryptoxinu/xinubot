import CoreGraphics
import Testing
import XinuCompat
import XinuProtocol

@testable import XinuFeatures

/// From a finger or the pointer to the events of the computer (rules 25 to 28 of L54).
@Suite struct InputMapperTests {
  /// A picture of 1000 by 500 in a room of 500 by 500: half as large, with 125 free above it.
  private func mapper() -> InputMapper {
    var mapper = InputMapper()
    mapper.port.show(CGSize(width: 1000, height: 500), in: CGSize(width: 500, height: 500))
    return mapper
  }

  private func pointer(
    _ phase: InputPointer.Phase, _ x: Double, _ y: Double, _ button: InputPointer.Button? = .left
  ) -> InputEvent { .pointer(InputPointer(phase: phase, x: x, y: y, button: button)) }

  @Test func aTapIsAClickAtThePixelUnderIt() {
    var mapper = mapper()
    #expect(
      mapper.events(for: .tap(CGPoint(x: 100, y: 225)))
        == [pointer(.down, 200, 200), pointer(.up, 200, 200)])
    #expect(
      mapper.events(for: .secondTap(CGPoint(x: 100, y: 225)))
        == [pointer(.down, 200, 200, .right), pointer(.up, 200, 200, .right)])
    #expect(mapper.events(for: .tap(CGPoint(x: 100, y: 20))).isEmpty, "beside the picture")
  }

  @Test func theFingerPullsThePage() {
    var mapper = mapper()
    #expect(
      mapper.events(for: .scroll(at: CGPoint(x: 250, y: 250), by: CGSize(width: 0, height: -30)))
        == [.scroll(InputScroll(x: 500, y: 250, dx: 0, dy: 60))])
  }

  /// What went down comes up again, also when the finger leaves the picture.
  @Test func aDragEndsWhereverTheFingerIs() {
    var mapper = mapper()
    #expect(mapper.events(for: .drag(.move, CGPoint(x: 100, y: 225))).isEmpty)
    #expect(mapper.events(for: .drag(.up, CGPoint(x: 100, y: 225))).isEmpty)
    #expect(
      mapper.events(for: .drag(.down, CGPoint(x: 100, y: 225))) == [pointer(.down, 200, 200)])
    #expect(
      mapper.events(for: .drag(.move, CGPoint(x: 600, y: 225))) == [pointer(.move, 999, 200, nil)])
    #expect(mapper.events(for: .drag(.up, CGPoint(x: 600, y: 0))) == [pointer(.up, 999, 0)])
    #expect(mapper.events(for: .drag(.down, CGPoint(x: 5, y: 5))).isEmpty)
    #expect(mapper.events(for: .drag(.up, CGPoint(x: 100, y: 225))).isEmpty)
  }

  @Test func twoFingersMoveThePictureAndSendNothing() {
    var mapper = mapper()
    let finger = CGPoint(x: 200, y: 250)
    let before = mapper.port.pixel(finger)
    #expect(mapper.events(for: .pinch(by: 2, at: finger)).isEmpty)
    #expect(mapper.port.zoom == 2)
    #expect(mapper.port.pixel(finger) == before, "what lies under the fingers stays there")
    #expect(mapper.events(for: .slide(CGSize(width: 9000, height: 0))).isEmpty)
    #expect(mapper.port.frame.minX == 0, "no black beside it")
    #expect(mapper.events(for: .pinch(by: 0.01, at: finger)).isEmpty)
    #expect(mapper.port.zoom == 1 && mapper.port.offset == .zero)
    #expect(mapper.events(for: .pinch(by: 100, at: finger)).isEmpty)
    #expect(mapper.port.zoom == Viewport.closest)
  }

  @Test func keysComeUpAgain() {
    #expect(
      InputMapper.press("Tab", isShifted: true)
        == [("ShiftLeft", true), ("Tab", true), ("Tab", false), ("ShiftLeft", false)].map {
          .key(InputKey(code: $0.0, down: $0.1))
        })
  }

  @Test func onlyWhatChangedIsTyped() {
    let back = InputMapper.press("Backspace")
    #expect(TypedDiff.events(from: "", to: "Sam") == [.text(InputText(text: "Sam"))])
    #expect(TypedDiff.events(from: "Sam", to: "Sa") == back)
    #expect(
      TypedDiff.events(from: "Sam", to: "Sun") == back + back + [.text(InputText(text: "un"))])
    #expect(TypedDiff.events(from: "a", to: "a👨‍👩‍👧") == [.text(InputText(text: "👨‍👩‍👧"))])
    #expect(TypedDiff.events(from: "a", to: "a").isEmpty)
    var words = TypedWords()
    #expect(words.events(to: "Sam").count == 1)
    words.begin()
    #expect(words.events(to: "").isEmpty, "emptying the field deletes nothing there")
  }

  // MARK: The queue

  private func text(_ text: String) -> InputEvent { .text(InputText(text: text)) }

  @Test func movesAreJoinedAndNothingElseIsLost() {
    var queue = InputQueue()
    queue.add((0..<50).map { pointer(.move, Double($0), 0, nil) }, on: 1)
    queue.add([pointer(.down, 1, 1), pointer(.up, 1, 1), text("a"), text("b")], on: 1)
    let batches = queue.next(gen: 3, takeId: "t")
    #expect(batches.count == 1 && batches[0].seq == 1 && batches[0].gen == 3)
    #expect(
      batches[0].events == [
        pointer(.move, 49, 0, nil), pointer(.down, 1, 1), pointer(.up, 1, 1), text("ab"),
      ])
  }

  /// A batch names one picture, and only a few are on their way.
  @Test func batchesGoInOrderAndWaitForTheirAnswer() {
    var queue = InputQueue()
    for frame in 1...6 { queue.add(InputMapper.press("Tab"), on: frame) }
    #expect(queue.next(gen: 1, takeId: "t").map(\.frame) == [1, 2, 3, 4])
    #expect(queue.next(gen: 1, takeId: "t").isEmpty)
    queue.answered(2)
    #expect(queue.next(gen: 1, takeId: "t").map(\.seq) == [5, 6])
    #expect(queue.again(gen: 2, takeId: "t").map(\.seq) == [3, 4, 5, 6])
    #expect(queue.again(gen: 2, takeId: "t").allSatisfy { $0.gen == 2 })
    #expect(!queue.isEmpty)
    queue.answered(6)
    #expect(queue.isEmpty)
  }

  @Test func aLongTextGoesInParts() {
    var queue = InputQueue()
    queue.add([text(String(repeating: "é", count: 9000))], on: 1)
    let words = queue.next(gen: 1, takeId: "t").flatMap(\.events).compactMap { event in
      if case .text(let text) = event { text.text } else { nil }
    }
    #expect(words.map(\.count) == [4000, 4000, 1000])
  }
}
