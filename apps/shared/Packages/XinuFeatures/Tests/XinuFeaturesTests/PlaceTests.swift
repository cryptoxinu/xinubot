import Testing

@testable import XinuFeatures

/// A new thread takes the place of the page that asked for it, however late the Mac answers.
@Suite struct PlaceTests {
  private let old = Place.thread("thr_old")
  private let new = Place.thread("thr_new")

  @Test func theNewThreadTakesThePlaceOfThePageThatAsked() {
    var path = [Place.bot("poppy"), old]
    path.replace(old, with: new)
    #expect(path == [.bot("poppy"), new])
  }

  @Test func anotherPageThatIsOpenByThenStays() {
    for left in [[Place.inbox], [old, .bot("poppy")], [.thread("thr_other")]] {
      var path = left
      path.replace(old, with: new)
      #expect(path == left)
    }
  }

  /// "Back" to the bots before the answer came: this once ended the app.
  @Test func afterBackNothingOpens() {
    var path: [Place] = []
    path.replace(.newBot, with: new)
    #expect(path.isEmpty)
  }

  @Test func aPageClosesItselfOnceAndNoOther() {
    let page = Place.card("crd_1")
    var path = [old, page]
    path.leave(page)
    path.leave(page)
    #expect(path == [old])
    path.leave(old)
    path.leave(old)
    #expect(path.isEmpty)
  }
}
