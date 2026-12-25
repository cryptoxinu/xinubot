import Testing

@testable import XinuFeatures

/// Whoever is at the end of a talk stays there, also while a message of theirs is on its way into it.
@Suite struct KeptEndTests {
  @Test func whatComesInOnTheWayToTheEndLosesItNot() {
    var end = KeptEnd()
    end.go()
    // A row of pictures came in below, so the end is further down when the movement is over.
    #expect(end.rests(isAtEnd: false))
    #expect(end.follows)
  }

  @Test func aFingerOnTheWayEndsIt() {
    var end = KeptEnd()
    end.go()
    end.moved(isAtEnd: false)
    #expect(!end.rests(isAtEnd: false))
    #expect(!end.follows)
  }

  @Test func aJumpOfTheSystemToTheTopEndsIt() {
    var end = KeptEnd()
    #expect(!end.rests(isAtEnd: false))
    #expect(!end.follows)
  }

  @Test func theEndIsFoundAgain() {
    var end = KeptEnd()
    end.moved(isAtEnd: false)
    end.moved(isAtEnd: true)
    #expect(!end.rests(isAtEnd: true))
    #expect(end.follows)
  }
}
