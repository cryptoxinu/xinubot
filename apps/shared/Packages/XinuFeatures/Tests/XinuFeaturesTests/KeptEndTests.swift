import Testing

@testable import XinuFeatures

/// Whoever is at the end of a talk stays there, also while a message of theirs is on its way into it.
@Suite struct KeptEndTests {
  @Test func whatComesInOnTheWayToTheEndLosesItNot() {
    var end = KeptEnd()
    end.go()
    // A row of pictures came in below, so the end is further down when the movement is over.
    let movesOn = end.rests(isAtEnd: false)
    #expect(movesOn)
    #expect(end.follows)
  }

  @Test func aFingerOnTheWayEndsIt() {
    var end = KeptEnd()
    end.go()
    end.moved(isAtEnd: false)
    let movesOn = end.rests(isAtEnd: false)
    #expect(!movesOn)
    #expect(!end.follows)
  }

  @Test func aJumpOfTheSystemToTheTopEndsIt() {
    var end = KeptEnd()
    let movesOn = end.rests(isAtEnd: false)
    #expect(!movesOn)
    #expect(!end.follows)
  }

  @Test func theEndIsFoundAgain() {
    var end = KeptEnd()
    end.moved(isAtEnd: false)
    end.moved(isAtEnd: true)
    let movesOn = end.rests(isAtEnd: true)
    #expect(!movesOn)
    #expect(end.follows)
  }
}
