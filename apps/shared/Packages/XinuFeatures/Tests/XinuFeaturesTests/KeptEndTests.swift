import CoreGraphics
import Testing

@testable import XinuFeatures

/// Whoever is at the end of a talk stays there, also while a message of theirs is on its way into it.
@Suite struct KeptEndTests {
  @Test func whatComesInOnTheWayToTheEndLosesItNot() {
    var end = KeptEnd()
    end.go()
    // A row of pictures came in below, so the end is further down when the movement is over.
    let movesOn = end.rests(isAtEnd: false, at: 400)
    #expect(movesOn)
    #expect(end.follows)
  }

  @Test func aFingerOnTheWayEndsIt() {
    var end = KeptEnd()
    end.go()
    end.moved(isAtEnd: false)
    let movesOn = end.rests(isAtEnd: false, at: 400)
    #expect(!movesOn)
    #expect(!end.follows)
  }

  @Test func aJumpOfTheSystemToTheTopEndsIt() {
    var end = KeptEnd()
    end.starts(at: 400, lastEnd: 400)
    let movesOn = end.rests(isAtEnd: false, at: 0)
    #expect(!movesOn)
    #expect(!end.follows)
  }

  /// VoiceOver, a switch or a test goes to a button further up. The talk is there before the movement is told of.
  @Test func aJumpToARowIsNotFetchedBack() {
    var end = KeptEnd()
    end.starts(at: 120, lastEnd: 400)
    let movesOn = end.rests(isAtEnd: false, at: 120)
    #expect(!movesOn)
    #expect(!end.follows)
  }

  /// A talk opens: it moves a little by itself, and its cards come in below meanwhile. The move was not one to the end, and
  /// still nobody has left it.
  @Test(arguments: [0, 60] as [CGFloat]) func whatGrowsBelowIsNoJump(way: CGFloat) {
    var end = KeptEnd()
    end.starts(at: 0, lastEnd: 0)
    let movesOn = end.rests(isAtEnd: false, at: way)
    #expect(movesOn)
    #expect(end.follows)
  }

  @Test func aFingerThatLeftTheEndIsNotFetchedBack() {
    var end = KeptEnd()
    end.starts(at: 400, lastEnd: 400)
    end.moved(isAtEnd: false)
    let movesOn = end.rests(isAtEnd: false, at: 400)
    #expect(!movesOn)
    #expect(!end.follows)
  }

  @Test func theEndIsFoundAgain() {
    var end = KeptEnd()
    end.moved(isAtEnd: false)
    end.moved(isAtEnd: true)
    let movesOn = end.rests(isAtEnd: true, at: 400)
    #expect(!movesOn)
    #expect(end.follows)
  }
}
