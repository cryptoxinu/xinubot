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

  /// The lengths said 3910. The row that is being read went down by more or less than that, for the rows above it had a
  /// guessed height until they were drawn.
  @Test(arguments: [21, -14, 0.2] as [CGFloat])
  func theRowThatIsReadPutsAWrongGuessRight(off: CGFloat) {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
    let row = KeptPlace.Row(id: "read", at: 800)
    _ = place.move(Self.before, Self.grown, oldest: "m1", isAtEnd: false) { row }
    let now = KeptPlace.Row(id: "read", at: 800 + 3910 + off)
    #expect(place.correct(now) == nil, "the move by the lengths comes first")
    _ = place.move(Self.grown, Self.landed, oldest: "m1", isAtEnd: false)
    #expect(place.correct(KeptPlace.Row(id: "other", at: 0)) == nil)
    let more = place.correct(now)
    if abs(off) < 0.5 { #expect(more == nil) } else { #expect(more == off) }
    #expect(place.correct(now) == nil, "once is enough")
  }

  /// A second page before the scroll has made up for the first one: the row is still the one that was read.
  @Test func twoPagesAreCorrectedTogether() {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m3", isAtEnd: false)
    _ = place.move(Self.before, Self.grown, oldest: "m2", isAtEnd: false) {
      KeptPlace.Row(id: "read", at: 800)
    }
    let twice = KeptPlace.Look(y: 690, length: 10_900)
    let next = place.move(Self.grown, twice, oldest: "m1", isAtEnd: false) {
      KeptPlace.Row(id: "far above", at: 700)
    }
    let both: CGFloat = 690 + 6910
    #expect(next == both)
    _ = place.move(
      twice, KeptPlace.Look(y: 7600, length: 10_900), oldest: "m1", isAtEnd: false)
    #expect(place.correct(KeptPlace.Row(id: "read", at: 800 + 6910 + 30)) == 30)
  }

  @Test func newWordsAtTheEndMoveNothing() {
    #expect(moves([(KeptPlace.Look(y: 700, length: 4300), "m2")]) == [nil])
  }
}
