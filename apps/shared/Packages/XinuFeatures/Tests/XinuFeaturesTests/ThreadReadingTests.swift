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
    let rows = RowsInView(StillTalk())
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

  @Test func onlyFollowingTheEndClearsTheSavedLine() {
    let desk = Desk()
    desk.go(.thread("thr_1"))
    let saved = ReadingPlace(row: "at 1", top: -10, reach: 1)
    desk.reading["thr_1"] = saved
    let rows = RowsInView(StillTalk())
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
    let rows = RowsInView(StillTalk())
    let item = TimelineItem(row: .moment(1), space: 0)
    rows.spans[item.id] = .init(top: -10, bottom: 90)
    rows.settle { rows.remember("thr_1", in: desk, items: [item], follows: false) }
    desk.forget()
    rows.end()
    #expect(desk.reading.isEmpty)
  }
}
