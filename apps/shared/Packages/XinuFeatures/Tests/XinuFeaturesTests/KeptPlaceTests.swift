import CoreGraphics
import Testing

@testable import XinuFeatures

/// What the reader sees of a list while older messages come in above. Nothing here asks how it is done.
@MainActor @Suite struct KeptPlaceTests {
  /// Rows of one line and of many, the same in each run.
  private static func heights(_ seed: Int, _ count: Int = 60) -> [CGFloat] {
    (0..<count).map { CGFloat(20 + ($0 * 7 + seed * 13) % 23 * 17) }
  }

  /// Read near the top of the first page.
  private func talk(_ seed: Int = 1, down: CGFloat = 500) -> FakeTalk {
    let talk = FakeTalk(FakeTalk.page(0, Self.heights(seed)))
    talk.frame()
    talk.frame(by: down)
    return talk
  }

  /// One frame, in which the row that is read goes as far as the reader scrolls and no further. What was drawn nowhere
  /// near is looked for by its name, as the screen does it a moment later.
  private func expectStill(
    _ talk: FakeTalk, by way: CGFloat = 0, at place: SourceLocation = #_sourceLocation,
    _ change: () -> Void = {}
  ) {
    let (read, was) = (talk.read, talk.top(talk.read))
    change()
    talk.frame(by: way)
    if let row = talk.inView.line.missing() {
      talk.show(row)
      talk.frame()
    }
    let off = talk.top(read) - (was - way)
    #expect(abs(off) < 1, "\(read) is off by \(off)", sourceLocation: place)
  }

  @Test(arguments: [false, true], [0, -47, 30, -160] as [CGFloat])
  func olderMessagesOfAnyLengthLeaveWhatIsReadInItsPlace(rowsFirst: Bool, way: CGFloat) {
    for seed in 1...12 {
      let talk = talk(seed)
      talk.tellsRowsFirst = rowsFirst
      for page in 1...3 {
        expectStill(talk, by: way) {
          talk.add(FakeTalk.page(page, Self.heights(seed * 5 + page)))
        }
        // On to the next page, past rows that nobody has drawn yet. No step of the reader is taken back.
        while talk.y > 600 { expectStill(talk, by: -90) }
      }
    }
  }

  /// The place is noted when the page is given to the list, and a finger goes on until the list has laid it out.
  @Test(arguments: [false, true], [-47, 30] as [CGFloat])
  func aStepRightBeforeAPageIsLaidOutIsNotTakenBack(rowsFirst: Bool, late: CGFloat) {
    for seed in 1...12 {
      let talk = talk(seed)
      talk.tellsRowsFirst = rowsFirst
      talk.late = late
      for page in 1...3 {
        let (read, was) = (talk.read, talk.top(talk.read))
        talk.add(FakeTalk.page(page, page == 2 ? [40, 25, 60] : Self.heights(seed + page)))
        talk.frame()
        if let row = talk.inView.line.missing() {
          talk.show(row)
          talk.frame()
        }
        let off = talk.top(read) - (was - late)
        #expect(abs(off) < 1, "\(read) is off by \(off)")
      }
    }
  }

  @Test(arguments: [false, true])
  func twoPagesAtOnceAreAsGoodAsOne(rowsFirst: Bool) {
    let talk = talk()
    talk.tellsRowsFirst = rowsFirst
    expectStill(talk, by: -20) {
      talk.add(FakeTalk.page(1, Self.heights(3)))
      talk.add(FakeTalk.page(2, Self.heights(9)))
    }
  }

  @Test func aMoveThatIsTakenInPartsArrivesAllTheSame() {
    let talk = talk()
    talk.most = 2500
    expectStill(talk, by: -20) { talk.add(FakeTalk.page(1, Self.heights(4))) }
  }

  /// Whoever reads further up is left alone, however much is said meanwhile, and a page finds its place as before.
  @Test(arguments: [false, true]) func newWordsAtTheEndMoveNothing(rowsFirst: Bool) {
    for seed in 1...12 {
      let talk = talk(seed)
      talk.tellsRowsFirst = rowsFirst
      for (index, height) in Self.heights(seed * 3, 24).enumerated() {
        expectStill(talk) { talk.append([.init(id: "new \(index)", height: height)]) }
        // Under a finger too.
        expectStill(talk, by: index.isMultiple(of: 2) ? -40 : 40) {
          talk.append([.init(id: "more \(index)", height: height)])
        }
      }
      expectStill(talk) { talk.add(FakeTalk.page(1, Self.heights(seed + 5))) }
      expectStill(talk) { talk.append([.init(id: "last", height: 900)]) }
    }
  }

  /// A page of a few short rows leaves the reader near the top, and the next one comes at once. They rest on one line all
  /// the while, so no step of theirs says that the page before is in its place.
  @Test(arguments: [false, true], [0, 1, 2])
  func pagesAndNewWordsMayComeTogether(rowsFirst: Bool, between: Int) {
    for seed in 1...12 {
      let talk = talk(seed)
      talk.tellsRowsFirst = rowsFirst
      for page in 1...5 {
        expectStill(talk) {
          talk.add(FakeTalk.page(page, page == 5 ? Self.heights(seed) : [40, 25, 60]))
          talk.append([.init(id: "at once \(page)", height: 400)])
        }
        for index in 0..<between {
          expectStill(talk) { talk.append([.init(id: "later \(page).\(index)", height: 900)]) }
        }
      }
    }
  }

  /// Whoever asked for the page and went down again before it came. Nothing near them has to be laid out anew.
  @Test(arguments: [false, true], [0, -47, 30] as [CGFloat])
  func aPageMayComeWhileOneReadsFurtherDown(rowsFirst: Bool, way: CGFloat) {
    for seed in 1...12 {
      let talk = talk(seed, down: 3000)
      talk.tellsRowsFirst = rowsFirst
      for page in 1...3 {
        expectStill(talk, by: way) {
          talk.add(FakeTalk.page(page, page == 2 ? [40, 25, 60] : Self.heights(seed + page)))
        }
        expectStill(talk)
      }
    }
  }

  /// The first message was deleted for good. An older one of any length takes its place, or none does.
  @Test(arguments: [false, true], [nil, 0, 40, 394] as [CGFloat?])
  func whatTakesThePlaceOfTheFirstMessageMovesNothing(rowsFirst: Bool, height: CGFloat?) {
    for seed in 1...12 {
      let talk = talk(seed)
      talk.tellsRowsFirst = rowsFirst
      // Nought stands for one that is as high as the one that goes.
      let new = height.map { $0 == 0 ? Self.heights(seed)[0] : $0 }
      expectStill(talk) {
        talk.drop("0.0")
        talk.add(FakeTalk.page(1, new.map { [$0] } ?? []))
      }
      expectStill(talk) { talk.append([.init(id: "last", height: 300)]) }
      expectStill(talk, by: -30)
      expectStill(talk) { talk.add(FakeTalk.page(2, Self.heights(seed + 5))) }
    }
  }

  /// The day above the first message goes when what was said before on that day comes in.
  @Test func theLineOfADayIsNoRowToHoldOnTo() {
    let day = FakeTalk.Row(id: "day", height: 30, isMoment: true)
    let talk = FakeTalk([day] + FakeTalk.page(0, Self.heights(1)))
    talk.frame()
    expectStill(talk) {
      talk.drop("day")
      talk.add(FakeTalk.page(1, Self.heights(2)))
    }
  }

  @Test func aRowThatTheListNoLongerLaysOutIsNotBelieved() {
    let talk = talk()
    talk.lingers = true
    talk.add(FakeTalk.page(1, Self.heights(8)))
    let read = talk.read
    talk.frame()
    #expect(talk.y > 2000, "it went back to \(talk.y), to \(read)")
  }

  /// Long tables can make the guess wrong by more than a window, and then the row is not drawn where the talk went.
  @Test func aRowThatWasMissedIsFoundByItsName() {
    let still = StillTalk(y: 440)
    let line = KeptPlace(still)
    let read = RowsInView.Span(top: 100, bottom: 300, at: 600, page: 0)
    #expect(
      !line.looked(page: 0, grew: 0, room: 700, inset: 60, isHeld: true) { ["read": read] })
    #expect(line.missing() == nil)
    #expect(line.looked(page: 1, grew: 4000, room: 700, inset: 60, isHeld: true) { [:] })
    #expect(still.y == 4440)
    #expect(line.missing() == "read")
    // It is found a good deal further down, at the top of the window.
    still.y = 6540
    line.heard("read", .init(top: 0, bottom: 200, at: 6600, page: 1))
    #expect(still.y == 6440)
    #expect(line.missing() == nil)
  }

  /// The row lies 500 lower than the length of the talk let one think, and says so in the middle of the move. At the next
  /// look nothing is new, and the place where the talk is then counts as the reader's.
  @Test func whatARowSaysInTheMiddleOfAMoveIsMadeGood() {
    let still = StillTalk()
    let line = KeptPlace(still)
    let read = RowsInView.Span(top: 100, bottom: 300, at: 100, page: 0)
    _ = line.looked(page: 0, grew: 0, room: 700, inset: 0, isHeld: true) { ["read": read] }
    still.laysOut = { y in
      line.heard("read", .init(top: 4600 - y, bottom: 4800 - y, at: 4600, page: 1))
    }
    #expect(!line.looked(page: 1, grew: 4000, room: 700, inset: 0, isHeld: true) { [:] })
    #expect(still.y == 4500)
    #expect(!line.looked(page: 1, grew: 0, room: 700, inset: 0, isHeld: true) { [:] })
    #expect(still.y == 4500)
    #expect(line.missing() == nil)
  }

  @Test func aListThatSaysSomethingElseAfterEachMoveIsNotFollowedForEver() {
    let still = StillTalk()
    let line = KeptPlace(still)
    let read = RowsInView.Span(top: 100, bottom: 300, at: 100, page: 0)
    _ = line.looked(page: 0, grew: 0, room: 700, inset: 0, isHeld: true) { ["read": read] }
    var moves = 0
    still.laysOut = { y in
      moves += 1
      let at = 4100 + 10 * CGFloat(moves)
      line.heard("read", .init(top: at - y, bottom: at + 200 - y, at: at, page: 1))
    }
    _ = line.looked(page: 1, grew: 4000, room: 700, inset: 0, isHeld: true) { [:] }
    #expect(moves == 4)
  }

  @Test func whoeverWentElsewhereIsNotFetchedBack() {
    let still = StillTalk(y: 500)
    let line = KeptPlace(still)
    let read = RowsInView.Span(top: 100, bottom: 300, at: 600, page: 0)
    _ = line.looked(page: 0, grew: 0, room: 700, inset: 0, isHeld: true) { ["read": read] }
    _ = line.looked(page: 1, grew: 4000, room: 700, inset: 0, isHeld: true) { [:] }
    still.y = 0
    #expect(line.missing() == nil)
    line.heard("read", .init(top: 4600, bottom: 4800, at: 4600, page: 1))
    #expect(still.y == 0)
  }

  /// In the middle of a swing the system can write back where the talk lay, as if it had never been moved for the page.
  /// The talk says so, or nobody does and it is seen when the row is looked for.
  @Test(arguments: [false, true]) func aMoveThatTheSystemTakesBackIsMadeAgain(isToldOf: Bool) {
    let still = StillTalk(y: 500)
    let line = KeptPlace(still)
    line.isMoved = true
    let read = RowsInView.Span(top: 100, bottom: 300, at: 600, page: 0)
    _ = line.looked(page: 0, grew: 0, room: 700, inset: 0, isHeld: true) { ["read": read] }
    #expect(line.looked(page: 1, grew: 4000, room: 700, inset: 0, isHeld: true) { [:] })
    #expect(still.y == 4500)
    // The swing has gone on by 60 since.
    still.y = 440
    if isToldOf {
      #expect(!line.looked(page: 1, grew: 0, room: 700, inset: 0, isHeld: true) { [:] })
    } else {
      #expect(line.missing() == nil)
    }
    #expect(still.y == 4440)
    // The row stands where the swing has brought it, and nothing of that is taken back.
    line.heard("read", .init(top: 160, bottom: 360, at: 4600, page: 1))
    #expect(still.y == 4440)
    #expect(line.missing() == nil)
  }

  /// The key Home, or a tap at the top of the phone, in the frame after a page came in. A finger led to where the page was
  /// asked for, and its swing was over before the page came.
  @Test func whoeverGoesToTheTopStaysThere() {
    for seed in 1...12 {
      let talk = talk(seed)
      talk.add(FakeTalk.page(1, Self.heights(seed + 3)))
      talk.frame()
      talk.frame(by: -100_000, isFinger: false)
      if let row = talk.inView.line.missing() { talk.show(row) }
      talk.frame()
      // The list measures the rows up there and shifts a little by itself.
      #expect(talk.y < FakeTalk.room, "it stands at \(talk.y)")
    }
  }

  /// The key Home comes without a finger. The list then shifts a little off the top, and that is no move undone.
  @Test(arguments: [false, true]) func theKeyHomeIsNotTakenForAMoveUndone(isToldOf: Bool) {
    let still = StillTalk(y: 500)
    let line = KeptPlace(still)
    let read = RowsInView.Span(top: 100, bottom: 300, at: 600, page: 0)
    _ = line.looked(page: 0, grew: 0, room: 700, inset: 0, isHeld: true) { ["read": read] }
    #expect(line.looked(page: 1, grew: 4000, room: 700, inset: 0, isHeld: true) { [:] })
    #expect(still.y == 4500)
    still.y = 8
    if isToldOf {
      #expect(!line.looked(page: 1, grew: 0, room: 700, inset: 0, isHeld: true) { [:] })
    }
    #expect(line.missing() == nil)
    line.heard("read", .init(top: 4592, bottom: 4792, at: 4600, page: 1))
    #expect(still.y == 8)
  }

  @Test func atTheEndTheEndIsHeldByOthers() {
    let talk = talk()
    talk.isHeld = false
    let y = talk.y
    talk.add(FakeTalk.page(1, Self.heights(2)))
    talk.frame()
    #expect(talk.y == y)
  }
}
