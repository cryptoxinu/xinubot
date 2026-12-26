import Foundation
import Testing
import XinuProtocol

@testable import XinuFeatures

/// Older messages come in above what the owner reads: a talk of 4000 points, read at 700.
@Suite struct KeptPlaceTests {
  private static let before = KeptPlace.Look(y: 700, length: 4000)
  private static let grown = KeptPlace.Look(y: 690, length: 7900)
  private static let landed = KeptPlace.Look(y: 4600, length: 7900)

  /// Where the scroll is asked to go at each look.
  private func moves(
    _ looks: [(KeptPlace.Look, oldest: MessageId)], isAtEnd: Bool = false
  ) -> [CGFloat?] {
    var place = KeptPlace()
    var last = Self.before
    _ = place.move(last, last, oldest: "m2", isAtEnd: isAtEnd)
    return looks.map { look, oldest in
      defer { last = look }
      return place.move(last, look, oldest: oldest, isAtEnd: isAtEnd)
    }
  }

  @Test func whatIsReadKeepsItsDistanceToTheEnd() {
    let next = KeptPlace.Look(y: 4580, length: 7900)
    #expect(
      moves([(Self.grown, "m1"), (Self.landed, "m1"), (next, "m1")]) == [4600, nil, nil])
  }

  @Test func aMoveThatWasSwallowedIsAskedForAgain() {
    let still = KeptPlace.Look(y: 680, length: 7900)
    #expect(moves([(Self.grown, "m1"), (still, "m1")]) == [4600, 4590])
  }

  @Test func aMoveThatTheFingerUndidIsAskedForAgain() {
    #expect(
      moves([(Self.grown, "m1"), (Self.landed, "m1"), (Self.grown, "m1")]) == [4600, nil, 4600])
  }

  @Test func atTheEndTheEndStays() {
    #expect(moves([(Self.grown, "m1")], isAtEnd: true) == [nil])
  }

  @Test func newWordsAtTheEndMoveNothing() {
    #expect(moves([(KeptPlace.Look(y: 700, length: 4300), "m2")]) == [nil])
  }
}
