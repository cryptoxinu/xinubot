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
    _ looks: [(KeptPlace.Look, oldest: MessageId)], isAtEnd: Bool = false, isRunning: Bool = false
  ) -> [CGFloat?] {
    var place = KeptPlace()
    var last = Self.before
    _ = place.move(last, last, oldest: "m2", isAtEnd: isAtEnd)
    return looks.map { look, oldest in
      defer { last = look }
      return place.move(last, look, oldest: oldest, isAtEnd: isAtEnd, isRunning: isRunning)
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
      moves([(Self.grown, "m1"), (Self.landed, "m1"), (Self.grown, "m1")], isRunning: true)
        == [4600, nil, 4600])
  }

  /// The key Home, or a tap at the top of the phone, right after a page came in.
  @Test func aJumpFarUpIsNotTakenForAMoveThatWasUndone() {
    let top = KeptPlace.Look(y: -87, length: 7900)
    #expect(moves([(Self.grown, "m1"), (Self.landed, "m1"), (top, "m1")]) == [4600, nil, nil])
  }

  /// The row was not drawn where the talk landed, and the owner went on. Meeting it later must not move the talk.
  @Test func aCorrectionThatComesTooLateIsLeftOut() {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
    _ = place.move(Self.before, Self.grown, oldest: "m1", isAtEnd: false) {
      KeptPlace.Row(id: "read", at: 800)
    }
    _ = place.move(Self.grown, Self.landed, oldest: "m1", isAtEnd: false)
    let further = KeptPlace.Look(y: 4000, length: 7900)
    _ = place.move(Self.landed, further, oldest: "m1", isAtEnd: false)
    #expect(place.correct(KeptPlace.Row(id: "read", at: 5000)) == nil)
  }

  @Test func atTheEndTheEndStays() {
    #expect(moves([(Self.grown, "m1")], isAtEnd: true) == [nil])
  }

  #if os(macOS)
    /// Home can arrive between the request to move by a page and the report that the scroll view moved.
    @Test func homeBeforeThePageMoveLandsCancelsIt() {
      let top = KeptPlace.Look(y: 0, length: 7900)
      #expect(moves([(Self.grown, "m1"), (top, "m1")]) == [4600, nil])
    }

    /// The scroll view can move some of the way as the page grows, then land past the point it was sent to.
    @Test func aPageCountsTheMovementTheMacAlreadyMade() {
      var place = KeptPlace()
      _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
      let partway = KeptPlace.Look(y: 1200, length: 7900)
      let next = place.move(Self.before, partway, oldest: "m1", isAtEnd: false) {
        KeptPlace.Row(id: "read", at: 800)
      }
      #expect(next == 4600)
      let past = KeptPlace.Look(y: 4656, length: 7900)
      _ = place.move(partway, past, oldest: "m1", isAtEnd: false)
      #expect(place.correct(KeptPlace.Row(id: "read", at: 4700)) == -56)
    }

    @Test func aPartialStepWhileWaitingDoesNotPushTheTargetFurtherDown() {
      let partway = KeptPlace.Look(y: 746, length: 7900)
      #expect(
        moves([(Self.grown, "m1"), (partway, "m1"), (Self.landed, "m1")]) == [4600, 4600, nil])
    }

    @Test func aStepPastHalfwayStillLeavesTheMacSomeWayToGo() {
      var place = KeptPlace()
      _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
      let grown = KeptPlace.Look(y: 700, length: 7900)
      let next = place.move(Self.before, grown, oldest: "m1", isAtEnd: false) {
        KeptPlace.Row(id: "read", at: 800)
      }
      #expect(next == 4600)
      let partway = KeptPlace.Look(y: 3000, length: 7900)
      #expect(place.move(grown, partway, oldest: "m1", isAtEnd: false) == 4600)
      #expect(place.owed == 1600)
      #expect(place.move(partway, Self.landed, oldest: "m1", isAtEnd: false) == nil)
      #expect(place.row?.id == "read")
      #expect(place.correct(.init(id: "read", at: 4734)) == 34)
    }

    @Test func aStepAsTheSecondPageArrivesCountsOnce() {
      var place = KeptPlace()
      _ = place.move(Self.before, Self.before, oldest: "m3", isAtEnd: false)
      let first = KeptPlace.Look(y: 700, length: 7900)
      let next = place.move(Self.before, first, oldest: "m2", isAtEnd: false) {
        KeptPlace.Row(id: "read", at: 800)
      }
      #expect(next == 4600)
      let second = KeptPlace.Look(y: 756, length: 10_900)
      let both = place.move(first, second, oldest: "m1", isAtEnd: false) {
        KeptPlace.Row(id: "other", at: 780)
      }
      #expect(both == 7600)
      let landed = KeptPlace.Look(y: 7600, length: 10_900)
      #expect(place.move(second, landed, oldest: "m1", isAtEnd: false) == nil)
      #expect(place.row?.id == "read")
      #expect(place.correct(.init(id: "read", at: 7700)) == nil)
    }

    @Test(arguments: [1, -1] as [CGFloat])
    func aPartialCorrectionKeepsTheLineForAnotherMeasurement(direction: CGFloat) {
      var place = KeptPlace()
      _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
      _ = place.move(Self.before, Self.grown, oldest: "m1", isAtEnd: false) {
        KeptPlace.Row(id: "read", at: 800)
      }
      _ = place.move(Self.grown, Self.landed, oldest: "m1", isAtEnd: false)
      let measured = KeptPlace.Row(id: "read", at: 4710 + direction * 34)
      #expect(place.correct(measured) == direction * 34)
      let part = KeptPlace.Look(y: 4600 + direction * 10, length: 7900)
      let next = place.move(Self.landed, part, oldest: "m1", isAtEnd: false)
      #expect(next == part.y + direction * 24)
      #expect(place.row?.id == "read")
      #expect(place.correct(measured) == nil)
      let revised = KeptPlace.Row(id: "read", at: measured.at + direction * 6)
      #expect(place.correct(revised) == direction * 30)
      let landed = KeptPlace.Look(y: part.y + direction * 30, length: 7900)
      #expect(place.move(part, landed, oldest: "m1", isAtEnd: false) == nil)
      #expect(place.correct(revised) == nil)
      #expect(place.correct(.init(id: "read", at: revised.at - 4)) == -4)
      let top = KeptPlace.Look(y: 0, length: 7900)
      #expect(place.move(landed, top, oldest: "m1", isAtEnd: false) == nil)
      #expect(place.row == nil)
    }

    /// The first measurement and its correction can both precede the final layout of a long answer.
    @Test func aSecondMeasurementKeepsTheSameLineUntilTheReaderMoves() {
      var place = KeptPlace()
      _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
      _ = place.move(Self.before, Self.grown, oldest: "m1", isAtEnd: false) {
        KeptPlace.Row(id: "read", at: 800)
      }
      _ = place.move(Self.grown, Self.landed, oldest: "m1", isAtEnd: false)
      #expect(place.correct(KeptPlace.Row(id: "read", at: 4744)) == 34)
      let measured = KeptPlace.Look(y: 4634, length: 7844)
      _ = place.move(Self.landed, measured, oldest: "m1", isAtEnd: false)
      let final = KeptPlace.Row(id: "read", at: 4688)
      #expect(place.correct(final) == -56)
      #expect(place.correct(final) == nil)
      let top = KeptPlace.Look(y: -87, length: 7844)
      #expect(place.move(measured, top, oldest: "m1", isAtEnd: false) == nil)
      #expect(place.correct(KeptPlace.Row(id: "read", at: 4690)) == nil)
    }
  #endif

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

  /// A place that landed while the talk coasts, with a correction of 160 just asked for.
  private static func coasting(direction: CGFloat = 1) -> KeptPlace {
    var place = KeptPlace()
    _ = place.move(before, before, oldest: "m2", isAtEnd: false, isRunning: true)
    _ = place.move(before, grown, oldest: "m1", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    _ = place.move(grown, landed, oldest: "m1", isAtEnd: false, isRunning: true)
    let measured = KeptPlace.Row(id: "read", at: 800 + 3910 + direction * 160)
    #expect(place.correct(measured, isCoasting: true) == direction * 160)
    return place
  }

  private static let coasted = KeptPlace.Look(y: 4553, length: 7900)

  @Test func touchDownCancelsAnUnfinishedPageMove() {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
    _ = place.move(Self.before, Self.grown, oldest: "m1", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    #expect(place.owed > 0)
    #expect(place.endCoasting(atRest: false) == nil)
    #expect(place.owed == 0)
    #expect(place.row == nil)
    let next = place.move(Self.grown, Self.grown, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(next == nil)
  }

  @Test func aCorrectionThatACoastingTalkSwallowedIsAskedForAgain() {
    var place = Self.coasting()
    let again = place.move(
      Self.landed, Self.coasted, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(again == 4713)
    let taken = place.move(
      Self.coasted, KeptPlace.Look(y: 4712.7, length: 7900), oldest: "m1", isAtEnd: false,
      isRunning: true)
    #expect(taken == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  @Test(arguments: [true, false])
  func whatWasSwallowedToTheEndIsPutRightAtRestAndNotUnderAFinger(isAtRest: Bool) {
    var place = Self.coasting()
    _ = place.move(Self.landed, Self.coasted, oldest: "m1", isAtEnd: false, isRunning: true)
    let last = place.endCoasting(atRest: isAtRest)
    let wanted: CGFloat? = isAtRest ? 160 : nil
    #expect(last == wanted)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  /// Part of the first move arrives with the second page. It shortens the move left to take,
  /// but the row still travelled the full height of both pages.
  @Test(arguments: [756, 3000] as [CGFloat])
  func aStepWithTheSecondPageWhileCoastingCountsOnce(y: CGFloat) {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m3", isAtEnd: false)
    let first = KeptPlace.Look(y: 700, length: 7900)
    let next = place.move(Self.before, first, oldest: "m2", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    #expect(next == 4600)
    let second = KeptPlace.Look(y: y, length: 10_900)
    let both = place.move(first, second, oldest: "m1", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "other", at: 780)
    }
    #expect(both == 7600)
    let landed = KeptPlace.Look(y: 7600, length: 10_900)
    #expect(place.move(second, landed, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.row?.id == "read")
    #expect(place.correct(.init(id: "read", at: 7700), isCoasting: true) == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  /// Geometry can report a step on its own, and the first destination after the second request.
  @Test(arguments: [true, false])
  func aCoastingStepPaysOnlyItsPartOfTheTwoPages(separate: Bool) {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m3", isAtEnd: false)
    let first = KeptPlace.Look(y: 700, length: 7900)
    _ = place.move(Self.before, first, oldest: "m2", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    let part = KeptPlace.Look(y: 756, length: 7900)
    if separate {
      #expect(place.move(first, part, oldest: "m2", isAtEnd: false, isRunning: true) == 4600)
    }
    let second = KeptPlace.Look(y: 756, length: 10_900)
    let next = place.move(
      separate ? part : first, second, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(next == 7600)
    let earlier = KeptPlace.Look(y: 4600, length: 10_900)
    #expect(place.move(second, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == 7600)
    #expect(place.owed == 3000)
    let landed = KeptPlace.Look(y: 7600, length: 10_900)
    #expect(place.move(earlier, landed, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(.init(id: "read", at: 7734), isCoasting: true) == 34)
  }

  private func requestBothPages(_ place: inout KeptPlace) -> KeptPlace.Look {
    _ = place.move(Self.before, Self.before, oldest: "m3", isAtEnd: false)
    let first = KeptPlace.Look(y: 700, length: 7900)
    let next = place.move(Self.before, first, oldest: "m2", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    #expect(next == 4600)
    let second = KeptPlace.Look(y: 756, length: 10_900)
    #expect(place.move(first, second, oldest: "m1", isAtEnd: false, isRunning: true) == 7600)
    return second
  }

  /// The first destination can be reported on the way down, or only after the second one.
  @Test(arguments: [true, false])
  func aReturnToTheFirstPageRetriesOnlyTheSecond(reportFirst: Bool) {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    if reportFirst {
      #expect(place.move(second, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    }
    let landed = place.move(
      reportFirst ? earlier : second, both, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(landed == nil)
    #expect(place.move(both, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    #expect(place.owed == both.y - earlier.y)
    #expect(place.move(earlier, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(.init(id: "read", at: 7734), isCoasting: true) == 34)
  }

  @Test func aPageRetryReplacesTheOutstandingRowCorrection() {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    let measured = KeptPlace.Row(id: "read", at: 7734)
    #expect(place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(measured, isCoasting: true) == 34)
    #expect(place.move(both, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    #expect(place.move(earlier, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(measured, isCoasting: true) == 34)
    #expect(place.endCoasting(atRest: true) == 34)
  }

  /// The first correction can land before the retry of the page that asked for it.
  @Test(arguments: [34, -34] as [CGFloat])
  func aDelayedCorrectionCanLandBeforeThePageRetry(off: CGFloat) {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    let measured = KeptPlace.Row(id: "read", at: 7700 + off)
    let corrected = KeptPlace.Look(y: both.y + off, length: second.length)
    #expect(place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(measured, isCoasting: true) == off)
    #expect(place.move(both, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    #expect(place.move(earlier, corrected, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.owed == 0)
    #expect(place.correct(measured, isCoasting: true) == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  /// A successful row move does not withdraw the page retry already sent to the scroll view.
  @Test(arguments: [34, -34] as [CGFloat], [true, false])
  func aPageRetryAfterTheCorrectionKeepsTheMeasuredLine(off: CGFloat, measuredAgain: Bool) {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    let measured = KeptPlace.Row(id: "read", at: 7700 + off)
    let corrected = KeptPlace.Look(y: both.y + off, length: second.length)
    #expect(place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(measured, isCoasting: true) == off)
    #expect(place.move(both, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    #expect(place.move(earlier, corrected, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    if measuredAgain { #expect(place.correct(measured, isCoasting: true) == nil) }

    // The phase can also see this retry before geometry does.
    var idle = place
    #expect(idle.endCoasting(atRest: true, offset: both.y) == off)
    #expect(idle.endCoasting(atRest: true, offset: both.y) == nil)

    let next = place.move(corrected, both, oldest: "m1", isAtEnd: false, isRunning: true)
    let adjustment = place.correct(measured, isCoasting: true)
    #expect((next ?? adjustment.map { both.y + $0 }) == corrected.y)
    #expect(place.move(both, corrected, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(measured, isCoasting: true) == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  /// A coast moved the destination up by 47. Only a landing at the old request belongs to us.
  @Test(arguments: [4600, 4620] as [CGFloat], [true, false])
  func aPageLandingPastItsRevisionKeepsTheCoast(y: CGFloat, revisedFirst: Bool) {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m2", isAtEnd: false)
    let first = KeptPlace.Look(y: 700, length: 7900)
    let part = KeptPlace.Look(y: 756, length: first.length)
    let coast = KeptPlace.Look(y: 709, length: first.length)
    let past = KeptPlace.Look(y: y, length: first.length)
    let measured = KeptPlace.Row(id: "read", at: 4700)
    let next = place.move(Self.before, first, oldest: "m1", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    #expect(next == 4600)
    #expect(place.move(first, part, oldest: "m1", isAtEnd: false, isRunning: true) == 4600)
    #expect(place.move(part, coast, oldest: "m1", isAtEnd: false, isRunning: true) == 4553)
    if revisedFirst {
      #expect(place.move(coast, Self.coasted, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
      #expect(place.correct(measured, isCoasting: true) == nil)
    }
    let from = revisedFirst ? Self.coasted : coast
    #expect(place.move(from, past, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    let expected: CGFloat? = y == 4600 ? -47 : nil
    #expect(place.correct(measured, isCoasting: true) == expected)
    #expect(place.endCoasting(atRest: true) == expected)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  @Test func aRevisedPageCanFollowTheOriginalBeforeTheRowReports() {
    let first = KeptPlace.Look(y: 700, length: 7900)
    let part = KeptPlace.Look(y: 756, length: first.length)
    let coast = KeptPlace.Look(y: 709, length: first.length)
    #expect(
      moves(
        [(first, "m1"), (part, "m1"), (coast, "m1"), (Self.landed, "m1"), (Self.coasted, "m1")],
        isRunning: true) == [4600, 4600, 4553, nil, nil])
  }

  @Test(arguments: [1, -1] as [CGFloat])
  func aRowRequestCanAlsoLandPastItsRevision(direction: CGFloat) {
    var place = Self.coasting(direction: direction)
    let coast = KeptPlace.Look(y: 4600 - direction * 47, length: Self.landed.length)
    let first = KeptPlace.Look(y: 4600 + direction * 160, length: coast.length)
    let revised = KeptPlace.Look(y: first.y - direction * 47, length: first.length)
    let next = place.move(Self.landed, coast, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(next == revised.y)
    let retry = place.move(coast, first, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(retry == revised.y)
    #expect(place.move(first, revised, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  @Test func aFirstPageRevisedBeforeTheSecondCanStillArriveLate() {
    var place = KeptPlace()
    _ = place.move(Self.before, Self.before, oldest: "m3", isAtEnd: false)
    let first = KeptPlace.Look(y: 700, length: 7900)
    let part = KeptPlace.Look(y: 756, length: first.length)
    let coast = KeptPlace.Look(y: 709, length: first.length)
    let next = place.move(Self.before, first, oldest: "m2", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    #expect(next == 4600)
    #expect(place.move(first, part, oldest: "m2", isAtEnd: false, isRunning: true) == 4600)
    #expect(place.move(part, coast, oldest: "m2", isAtEnd: false, isRunning: true) == 4553)
    let second = KeptPlace.Look(y: coast.y, length: 10_900)
    let both = KeptPlace.Look(y: 7553, length: second.length)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    #expect(place.move(coast, second, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    #expect(place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.move(both, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == both.y)
    #expect(place.owed == 2953)
    #expect(place.move(earlier, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(.init(id: "read", at: 7734), isCoasting: true) == 34)
  }

  @Test func aDelayedFirstPageReturnsToTheRevisedDestination() {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let coast = KeptPlace.Look(y: 709, length: second.length)
    let revised = KeptPlace.Look(y: 7553, length: second.length)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    #expect(place.move(second, coast, oldest: "m1", isAtEnd: false, isRunning: true) == revised.y)
    #expect(place.move(coast, revised, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    let retry = place.move(revised, earlier, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(retry == revised.y)
    #expect(place.owed == 2953)
    #expect(place.move(earlier, revised, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.correct(.init(id: "read", at: 7734), isCoasting: true) == 34)
  }

  @Test func coastingPastTheLandingForgetsTheEarlierDestination() {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    let further = KeptPlace.Look(y: 7553, length: second.length)
    let earlier = KeptPlace.Look(y: 4600, length: second.length)
    #expect(place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.move(both, further, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    #expect(place.move(further, earlier, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
  }

  @Test(arguments: [1, -1] as [CGFloat], [true, false])
  func aCoastingCorrectionTakesOnlyTheRemainingStep(direction: CGFloat, atRest: Bool) {
    var place = KeptPlace()
    let second = requestBothPages(&place)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    #expect(place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    let measured = KeptPlace.Row(id: "read", at: 7700 + direction * 34)
    #expect(place.correct(measured, isCoasting: true) == direction * 34)
    let part = KeptPlace.Look(y: both.y + direction * 10, length: both.length)
    let final = KeptPlace.Look(y: both.y + direction * 34, length: both.length)
    #expect(place.move(both, part, oldest: "m1", isAtEnd: false, isRunning: true) == final.y)
    if atRest {
      #expect(place.endCoasting(atRest: true) == direction * 24)
    } else {
      #expect(place.move(part, final, oldest: "m1", isAtEnd: false, isRunning: true) == nil)
    }
    #expect(place.endCoasting(atRest: true) == nil)
  }

  @Test(arguments: [true, false])
  func anotherPageIncludesTheUnfinishedCorrectionOnce(separate: Bool) {
    var place = Self.coasting()
    let part = KeptPlace.Look(y: 4610, length: Self.landed.length)
    if separate {
      #expect(place.move(Self.landed, part, oldest: "m1", isAtEnd: false, isRunning: true) == 4760)
    }
    let next = KeptPlace.Look(y: part.y, length: 10_900)
    let target = place.move(
      separate ? part : Self.landed, next, oldest: "m0", isAtEnd: false, isRunning: true)
    #expect(target == 7760)
    let landed = KeptPlace.Look(y: 7760, length: next.length)
    #expect(place.move(next, landed, oldest: "m0", isAtEnd: false, isRunning: true) == nil)
    #expect(place.row?.id == "read")
    #expect(place.correct(.init(id: "read", at: 7870), isCoasting: true) == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  @Test func aCoastingScrollCanUndoBothPagesAtOnce() {
    let first = KeptPlace.Look(y: 700, length: 7900)
    let second = KeptPlace.Look(y: 756, length: 10_900)
    let both = KeptPlace.Look(y: 7600, length: second.length)
    let back = KeptPlace.Look(y: first.y, length: second.length)
    #expect(
      moves(
        [(first, "m1"), (second, "m0"), (both, "m0"), (back, "m0"), (both, "m0")],
        isRunning: true) == [4600, 7600, nil, 7600, nil])
  }

  @Test func aPartialStepCanBeUndoneBeforeThePageLands() {
    let first = KeptPlace.Look(y: 700, length: 7900)
    let part = KeptPlace.Look(y: 756, length: first.length)
    #expect(
      moves([(first, "m1"), (part, "m1"), (first, "m1"), (Self.landed, "m1")], isRunning: true)
        == [4600, 4600, 4600, nil])
  }

  /// Coasting by the same distance in one or two frames must leave the same line in view.
  @Test(arguments: [true, false])
  func naturalMotionAfterAPartialStepMovesTheTarget(split: Bool) {
    let first = KeptPlace.Look(y: 700, length: 7900)
    let part = KeptPlace.Look(y: 756, length: first.length)
    let halfway = KeptPlace.Look(y: part.y - 24, length: first.length)
    let further = KeptPlace.Look(y: part.y - 47, length: first.length)
    var looks: [(KeptPlace.Look, oldest: MessageId)] = [(first, "m1"), (part, "m1")]
    if split { looks.append((halfway, "m1")) }
    looks.append((further, "m1"))
    looks.append((Self.coasted, "m1"))
    let expected: [CGFloat?] = split ? [4600, 4600, 4576, 4553, nil] : [4600, 4600, 4553, nil]
    #expect(moves(looks, isRunning: true) == expected)
  }

  @Test func coastingOnAfterLandingForgetsTheOldPage() {
    let first = KeptPlace.Look(y: 700, length: 7900)
    #expect(
      moves(
        [(first, "m1"), (Self.landed, "m1"), (Self.coasted, "m1"), (first, "m1")],
        isRunning: true) == [4600, nil, nil, nil])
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
