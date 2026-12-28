import SwiftUI
import Testing
import XinuCards
import XinuCardsTesting

@testable import XinuFeatures

@MainActor @Suite struct ThreadReadingTests {
  private let stage = Stage(host: HarnessHost(), catalog: Catalog([]))

  @Test func onlyTheVisibleTalkAndCardsCountAsRead() {
    let desk = Desk()
    desk.go(.thread("thr_1"))
    desk.width = 1280
    desk.open(card: "crd_panel", in: nil)
    let view = ReadingVisibility(stage: stage, desk: desk, phase: .active)
    #expect(view.showsTalk("thr_1"))
    #expect(view.showsCard("crd_row", in: "thr_1", isWhole: false, isVisible: true))

    desk.fill(true)
    #expect(!view.showsTalk("thr_1"))
    #expect(!view.showsCard("crd_row", in: "thr_1", isWhole: false, isVisible: true))
    #expect(!view.showsCard("crd_other", in: "thr_1", isWhole: true, isVisible: true))
    #expect(view.showsCard("crd_panel", in: "thr_1", isWhole: true, isVisible: false))
    desk.fill(false)
    desk.width = 600
    #expect(!view.showsTalk("thr_1"))
    #expect(!view.showsCard("crd_row", in: "thr_1", isWhole: false, isVisible: true))

    desk.width = 1280
    desk.isSigning = true
    #expect(!view.showsTalk("thr_1"))
    #expect(!view.showsCard("crd_row", in: "thr_1", isWhole: false, isVisible: true))
    #expect(!view.showsCard("crd_panel", in: "thr_1", isWhole: true, isVisible: false))
    desk.isSigning = false
    #expect(view.showsTalk("thr_1"))
    desk.go(.thread("thr_2"))
    #expect(!view.showsTalk("thr_1"))
  }

  @Test func aPhoneStillNeedsAnActiveSceneAndAVisibleRow() {
    let active = ReadingVisibility(stage: stage, desk: nil, phase: .active)
    #expect(active.showsTalk("thr_1"))
    #expect(!active.showsCard("crd_1", in: "thr_1", isWhole: false, isVisible: false))
    #expect(active.showsCard("crd_1", in: "thr_1", isWhole: true, isVisible: false))
    let inactive = ReadingVisibility(stage: stage, desk: nil, phase: .inactive)
    #expect(!inactive.showsTalk("thr_1"))
    #expect(!inactive.showsCard("crd_1", in: "thr_1", isWhole: true, isVisible: true))
  }

  @Test func signingOnThePhoneHidesTheTalkAndItsCards() async {
    let view = ReadingVisibility(stage: stage, desk: nil, phase: .active)
    await stage.perform(.sign(.owner(Samples.rules)), card: nil)
    #expect(!view.showsTalk("thr_1"))
    #expect(!view.showsCard("crd_1", in: "thr_1", isWhole: false, isVisible: true))
    #expect(!view.showsCard("crd_1", in: "thr_1", isWhole: true, isVisible: true))

    stage.endSigning()
    #expect(view.showsTalk("thr_1"))
    #expect(view.showsCard("crd_1", in: "thr_1", isWhole: false, isVisible: true))
  }

  @Test func onlyTheCardOnThePhoneSheetCountsAsRead() async {
    let view = ReadingVisibility(stage: stage, desk: nil, phase: .active)
    stage.open("crd_sheet", in: "thr_1")
    #expect(!view.showsTalk("thr_1"))
    #expect(!view.showsCard("crd_sheet", in: "thr_1", isWhole: false, isVisible: true))
    #expect(!view.showsCard("crd_other", in: "thr_1", isWhole: true, isVisible: true))
    #expect(view.showsCard("crd_sheet", in: "thr_1", isWhole: true, isVisible: false))

    await stage.perform(.sign(.owner(Samples.rules)), card: nil)
    #expect(!view.showsCard("crd_sheet", in: "thr_1", isWhole: true, isVisible: false))
    stage.endSigning()
    #expect(view.showsCard("crd_sheet", in: "thr_1", isWhole: true, isVisible: false))
    #expect(!view.showsTalk("thr_1"))

    stage.open(nil)
    #expect(view.showsTalk("thr_1"))
    #expect(view.showsCard("crd_other", in: "thr_1", isWhole: false, isVisible: true))
  }

  @Test(arguments: [false, true])
  func switchingTalksBeforeTheScrollSettlesKeepsTheLastLine(rowsLeaveFirst: Bool) {
    let desk = Desk()
    desk.go(.thread("thr_1"))
    let rows = RowsInView()
    let items = (1...3).map { TimelineItem(row: .moment($0), space: 0) }
    rows.spans[items[0].id] = .init(top: -12, bottom: 88)
    rows.settle { Issue.record("An earlier scroll won") }
    rows.spans[items[0].id] = .init(top: -130, bottom: -30)
    rows.spans[items[1].id] = .init(top: -30, bottom: 70)
    rows.settle { rows.remember("thr_1", in: desk, items: items, follows: false) }
    rows.spans[items[1].id] = .init(top: -34, bottom: 66)
    desk.go(.thread("thr_2"))
    if rowsLeaveFirst { rows.remove(items[1].id) }
    rows.end()
    if !rowsLeaveFirst { rows.remove(items[1].id) }
    desk.go(.thread("thr_1"))
    #expect(desk.reading["thr_1"] == ReadingPlace(row: items[1].id, top: -34, reach: 2))
    #expect(desk.reading["thr_2"] == nil)
  }

  @MainActor private final class Told { var times = 0 }

  /// A row can report its new height between touch-down and the first movement of the finger.
  @Test func aRowCallbackAtTouchDownCannotMoveTheTalk() {
    let rows = RowsInView()
    let told = Told()
    var place = KeptPlace()
    let before = KeptPlace.Look(y: 700, length: 4000)
    let grown = KeptPlace.Look(y: 700, length: 7900)
    let landed = KeptPlace.Look(y: 4600, length: 7900)
    _ = place.move(before, before, oldest: "m2", isAtEnd: false)
    _ = place.move(before, grown, oldest: "m1", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    _ = place.move(grown, landed, oldest: "m1", isAtEnd: false, isRunning: true)
    rows.offset = landed.y
    #expect(place.row?.id == "read")
    rows.watch("read") {
      told.times += 1
      if let now = rows.settled("read") { #expect(place.correct(now) == nil) }
    }
    defer { rows.unwatch() }
    #expect(place.endCoasting(atRest: false) == nil)
    rows.moved("read", to: .init(top: 134, bottom: 234, at: 4734))
    #expect(told.times == 1)
    #expect(place.row == nil)
    #expect(place.endCoasting(atRest: true) == nil)
  }

  /// A page can replace the first date and recycle the old rows before the scroll view reports its new size.
  @Test func aPageUsesTheLayoutFromBeforeTheRowsWereRecycled() {
    let rows = RowsInView()
    let items = (1...3).map { TimelineItem(row: .moment($0), space: 0) }
    rows.moved(items[1].id, to: .init(top: 0, bottom: 30, at: 700))
    rows.moved(items[2].id, to: .init(top: 40, bottom: 940, at: 740))
    rows.beforePage(nearTop: true)
    rows.remove(items[1].id)
    rows.remove(items[2].id)
    rows.moved(items[0].id, to: .init(top: 0, bottom: 30, at: 700))
    let page = [items[0], items[2]]
    #expect(rows.row(in: page, room: 700) == KeptPlace.Row(id: items[2].id, at: 740))
    #expect(rows.row(in: page, room: 700) == KeptPlace.Row(id: items[0].id, at: 700))
  }

  @Test(arguments: [ScrollPhase.tracking, .interacting])
  func aPageArrivingUnderAFingerCannotRestartTheMove(phase: ScrollPhase) {
    let rows = RowsInView()
    var place = KeptPlace()
    let before = KeptPlace.Look(y: 700, length: 4000)
    let grown = KeptPlace.Look(y: 700, length: 7900)
    _ = place.move(before, before, oldest: "m3", isAtEnd: false)
    _ = place.move(before, grown, oldest: "m2", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    rows.watch("read") { Issue.record("the old row was still watched") }
    let off = rows.changed(to: phase, place: &place)
    #expect(off == nil)
    rows.moved("read", to: .init(top: 134, bottom: 234, at: 4734))
    #expect(place.owed == 0)
    #expect(place.row == nil)
    let twice = KeptPlace.Look(y: 700, length: 10_900)
    let next = place.move(
      grown, twice, oldest: "m1", isAtEnd: false, isRunning: true, isHeld: phase.holdsRows
    ) { KeptPlace.Row(id: "other", at: 740) }
    #expect(next == nil)
    #expect(place.row == nil)
    let rest = rows.changed(to: .idle, place: &place)
    #expect(rest == nil)
    #expect(place.move(twice, twice, oldest: "m1", isAtEnd: false) == nil)
  }

  @Test func anAnimatedJumpTakesOverFromAPageMove() {
    let rows = RowsInView()
    var place = KeptPlace()
    let before = KeptPlace.Look(y: 700, length: 4000)
    let grown = KeptPlace.Look(y: 700, length: 7900)
    _ = place.move(before, before, oldest: "m3", isAtEnd: false)
    _ = place.move(before, grown, oldest: "m2", isAtEnd: false) {
      KeptPlace.Row(id: "read", at: 800)
    }
    rows.watch("read") { Issue.record("the jump still watched the old row") }
    let phase = ScrollPhase.animating
    let off = rows.changed(to: phase, place: &place)
    #expect(off == nil)
    #expect(place.owed == 0)
    #expect(place.row == nil)
    rows.moved("read", to: .init(top: 134, bottom: 234, at: 4734))
    let twice = KeptPlace.Look(y: 500, length: 10_900)
    let next = place.move(
      grown, twice, oldest: "m1", isAtEnd: false, isHeld: phase.holdsRows)
    #expect(next == nil)
    let rest = rows.changed(to: .idle, place: &place)
    #expect(rest == nil)
    #expect(place.move(twice, twice, oldest: "m1", isAtEnd: false) == nil)
  }

  @Test(arguments: [ScrollPhase.animating, .decelerating])
  func onlyACoastingTalkRetriesItsCorrectionAtRest(phase: ScrollPhase) {
    let rows = RowsInView()
    var place = KeptPlace()
    let before = KeptPlace.Look(y: 700, length: 4000)
    let grown = KeptPlace.Look(y: 700, length: 7900)
    let landed = KeptPlace.Look(y: 4600, length: 7900)
    _ = place.move(before, before, oldest: "m2", isAtEnd: false)
    _ = place.move(before, grown, oldest: "m1", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    _ = place.move(grown, landed, oldest: "m1", isAtEnd: false, isRunning: true)
    #expect(place.correct(.init(id: "read", at: 4734), isCoasting: true) == 34)
    let off = rows.changed(to: phase, place: &place)
    #expect(off == nil)
    let further = KeptPlace.Look(y: 4553, length: 7900)
    let coasting = phase == .decelerating
    let next = place.move(
      landed, further, oldest: "m1", isAtEnd: false, isRunning: coasting, isHeld: phase.holdsRows)
    #expect(next == (coasting ? 4587 : nil))
    let rest = rows.changed(to: .idle, place: &place)
    #expect(rest == (coasting ? 34 : nil))
  }

  /// The idle phase can see part or all of the correction before the next geometry callback.
  @Test(arguments: [1, -1] as [CGFloat], [10, 34, -47] as [CGFloat])
  func idleCountsOnlyTheCorrectionStillToCome(direction: CGFloat, progress: CGFloat) {
    let rows = RowsInView()
    var place = KeptPlace()
    let before = KeptPlace.Look(y: 700, length: 4000, topInset: 20)
    let first = KeptPlace.Look(y: 700, length: 7900, topInset: 20)
    let second = KeptPlace.Look(y: 756, length: 10_900, topInset: 20)
    let both = KeptPlace.Look(y: 7600, length: second.length, topInset: 20)
    _ = place.move(before, before, oldest: "m3", isAtEnd: false)
    _ = place.move(before, first, oldest: "m2", isAtEnd: false, isRunning: true) {
      KeptPlace.Row(id: "read", at: 800)
    }
    _ = place.move(first, second, oldest: "m1", isAtEnd: false, isRunning: true)
    _ = place.move(second, both, oldest: "m1", isAtEnd: false, isRunning: true)
    let measured = KeptPlace.Row(id: "read", at: 7700 + direction * 34)
    #expect(place.correct(measured, isCoasting: true) == direction * 34)
    rows.offset = both.y + both.topInset + direction * progress
    let rest = rows.changed(to: .idle, place: &place)
    if progress == 34 {
      #expect(rest == nil)
    } else {
      // An ordinary coast in the other direction carries the destination along with it.
      let target = both.y + direction * (34 + min(0, progress))
      #expect(rest.map { rows.offset + $0 - both.topInset } == target)
    }
    #expect(rows.changed(to: .idle, place: &place) == nil)
  }

  /// The talk hears of a scroll before its rows do. Until then a row still says where it lay.
  @Test func aRowThatHasNotHeardOfTheScrollIsNotAsked() {
    let rows = RowsInView()
    let items = (1...3).map { TimelineItem(row: .moment($0), space: 0) }
    let told = Told()
    rows.watch(items[1].id) { told.times += 1 }
    rows.moved(items[0].id, to: .init(top: -90, bottom: -10, at: 510))
    rows.moved(items[1].id, to: .init(top: 10, bottom: 50, at: 610))
    #expect(told.times == 1)
    #expect(rows.row(in: items, room: 700) == KeptPlace.Row(id: items[1].id, at: 610))
    #expect(rows.row(in: items, room: 5) == nil)
    rows.offset = 3500
    #expect(rows.settled(items[1].id) == nil)
    rows.moved(items[1].id, to: .init(top: 14, bottom: 54, at: 3514))
    #expect(rows.settled(items[1].id) == KeptPlace.Row(id: items[1].id, at: 3514))
    rows.unwatch()
    rows.moved(items[1].id, to: .init(top: 0, bottom: 40, at: 3514))
    #expect(told.times == 2)
  }

  @Test func onlyFollowingTheEndClearsTheSavedLine() {
    let desk = Desk()
    desk.go(.thread("thr_1"))
    let saved = ReadingPlace(row: "at 1", top: -10, reach: 1)
    desk.reading["thr_1"] = saved
    let rows = RowsInView()
    rows.settle { rows.remember("thr_1", in: desk, items: [], follows: false) }
    rows.end()
    #expect(desk.reading["thr_1"] == saved)

    rows.settle { rows.remember("thr_1", in: desk, items: [], follows: true) }
    rows.end()
    #expect(desk.reading["thr_1"] == nil)
  }

  @Test func aLateDisappearanceCannotRestoreAForgottenPlace() {
    let desk = Desk()
    desk.go(.thread("thr_1"))
    let rows = RowsInView()
    let item = TimelineItem(row: .moment(1), space: 0)
    rows.spans[item.id] = .init(top: -10, bottom: 90)
    rows.settle { rows.remember("thr_1", in: desk, items: [item], follows: false) }
    desk.forget()
    rows.end()
    #expect(desk.reading.isEmpty)
  }
}
