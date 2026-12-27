import Foundation
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

@MainActor
@Suite struct TalkStateTests {
  @Test func aTapListensUntilTheNextOne() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.talk.press()
    #expect(bench.talk.state == .preparing)
    bench.talk.release()
    try await eventually("it does not listen") { bench.talk.state == .listening }
    #expect(bench.talk.isHandsFree && bench.input.isOn && bench.audio.isListening)
    bench.input.hears("Book a table")
    try await eventually("the words did not come") { bench.field.text == "Book a table" }
    bench.talk.press()
    #expect(bench.talk.state == .finishing)
    bench.talk.release()
    try await eventually("nothing to look at") { bench.talk.state == .review("Book a table") }
    try await bench.isQuiet()
    #expect(bench.field.sent.isEmpty && bench.field.reviewed == ["Book a table"])
  }

  @Test func aHoldEndsWhenTheFingerLifts() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.talk.press()
    try await eventually("it does not listen") { bench.talk.state == .listening }
    bench.clock.pass(Talk.tap)
    bench.input.hears("Good morning")
    try await eventually("the words did not come") { bench.talk.heard.stable == "Good morning" }
    // The wait for the length of the press ends in a task of its own.
    try await Task.sleep(for: .milliseconds(20))
    #expect(!bench.talk.isHandsFree)
    bench.talk.release()
    try await eventually("the turn is not over") { bench.talk.state == .review("Good morning") }
  }

  @Test func whatIsTentativeIsShownAndNeverWrittenDown() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.hears("Fly to ", "Lima")
    try await eventually("the words did not come") { bench.talk.heard.tentative == "Lima" }
    #expect(bench.field.text == "Fly to ")
    bench.input.hears("Fly to Lisbon")
    try await eventually("the words did not come") { bench.field.text == "Fly to Lisbon" }
  }

  @Test func cancelTakesTheWordsAwayInEachState() async throws {
    let bench = try await Bench("Already here")
    defer { bench.end() }
    bench.talk.cancel()
    #expect(bench.talk.state == .idle)
    bench.talk.press()
    bench.talk.cancel()
    #expect(bench.talk.state == .idle)
    try await bench.isQuiet()
    try await bench.listens()
    bench.input.hears("Not this")
    try await eventually("the words did not come") { bench.field.text == "Already here Not this" }
    bench.talk.cancel()
    #expect(bench.talk.state == .idle && bench.field.text == "Already here")
    try await bench.isQuiet()
    bench.input.neverFinishes()
    try await bench.listens()
    bench.input.hears("Nor this")
    try await eventually("the words did not come") { bench.talk.heard.stable == "Nor this" }
    bench.talk.toggle()
    #expect(bench.talk.state == .finishing)
    bench.talk.cancel()
    #expect(bench.talk.state == .idle && bench.field.text == "Already here")
    try await bench.isQuiet()
    #expect(bench.field.sent.isEmpty && bench.field.reviewed.isEmpty)
  }

  @Test func manyQuickPressesLeaveOneMicrophone() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    for _ in 0..<5 {
      bench.talk.toggle()
      bench.talk.cancel()
    }
    bench.talk.toggle()
    try await eventually("it does not listen") { bench.talk.state == .listening }
    #expect(bench.input.isOn && bench.audio.isListening)
    bench.talk.cancel()
    try await bench.isQuiet()
  }

  @Test func nothingSaidSendsNothing() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.listens()
    bench.talk.toggle()
    try await eventually("nobody says so") { bench.talk.state == .failed(.noSpeech) }
    #expect(bench.field.text.isEmpty && bench.field.sent.isEmpty)
  }

  @Test func aMinuteWithoutAWordEndsTheTurnAndSendsNothing() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.listens()
    bench.clock.pass(.seconds(59))
    bench.input.hears("Remember the milk")
    try await eventually("the words did not come") { bench.talk.heard.stable != "" }
    try await eventually("the minute does not begin anew") {
      bench.clock.left.contains(Talk.longestSilence)
    }
    bench.clock.pass(.seconds(59))
    #expect(bench.talk.state == .listening)
    bench.clock.pass(.seconds(1))
    try await eventually("it goes on") { bench.talk.state == .review("Remember the milk") }
    #expect(bench.talk.note == .fellSilent && !bench.talk.isLeaving && bench.field.sent.isEmpty)
  }

  @Test func fiveMinutesAreTheMost() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.listens()
    // Somebody speaks before each minute of silence is over.
    for minute in 1...6 {
      bench.input.hears(String(repeating: "word ", count: minute))
      try await eventually("the words did not come") {
        bench.talk.heard.stable.count == minute * 5
          && bench.clock.left.contains(Talk.longestSilence)
      }
      #expect(bench.talk.state == .listening)
      bench.clock.pass(.seconds(minute == 6 ? 5 : 59))
    }
    try await eventually("it goes on") { bench.talk.state == .failed(.tooLong) }
    #expect(bench.field.reviewed == ["word word word word word word"])
  }

  @Test func anAnalyserThatNeverEndsKeepsWhatIsCertain() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.input.neverFinishes()
    try await bench.listens()
    bench.input.hears("Call the ", "plumb")
    try await eventually("the words did not come") { bench.talk.heard.stable == "Call the " }
    bench.talk.toggle()
    try await eventually("nothing ends it") { bench.clock.left.contains(Talk.longestFinish) }
    bench.clock.pass(Talk.longestFinish)
    try await eventually("the words are lost") { bench.talk.state == .review("Call the") }
  }

  // MARK: Sending by itself

  @Test func whatGoesByItselfCanBeTakenBack() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("Good night")
    #expect(bench.talk.isLeaving && bench.field.sent.isEmpty)
    try await eventually("nothing waits") { bench.clock.left.contains(Talk.undo) }
    bench.talk.keepHere()
    bench.clock.pass(Talk.undo)
    try await Task.sleep(for: .milliseconds(20))
    #expect(bench.field.sent.isEmpty && bench.field.text == "Good night")
  }

  @Test func withoutThatItLeavesAfterThreeSeconds() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("Good night")
    try await eventually("nothing waits") { bench.clock.left.contains(Talk.undo) }
    bench.clock.pass(Talk.undo)
    try await eventually("it was not sent") { bench.field.sent == ["Good night"] }
    #expect(bench.talk.state == .idle && !bench.talk.isLeaving)
  }

  @Test func wordsBesideOthersNeverGoByThemselves() async throws {
    let bench = try await Bench("Half a thought") { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("and the rest")
    #expect(!bench.talk.isLeaving && bench.field.text == "Half a thought and the rest")
  }

  // MARK: Stopping

  @Test(arguments: [true, false])
  func eachStopWordGoesAtOnce(sendsByItself: Bool) async throws {
    let bench = try await Bench("A draft") { $0.sendOnRelease = sendsByItself }
    defer { bench.end() }
    bench.field.work = .atWork
    let words = ["Stop.", "STOP IT", "No, wait!", "Don’t.", "Cancel that."]
    for word in words {
      try await bench.says(word)
      try await eventually("\(word) did not go") { bench.field.stopped.last == word }
    }
    #expect(bench.field.stopped == words && bench.field.text == "A draft")
    #expect(bench.field.reviewed.isEmpty && bench.field.sent.isEmpty)
  }

  @Test func otherwiseAStopWordIsAMessage() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.says("Stop.")
    bench.field.work = .atWork
    try await bench.says("Stop at the bakery")
    bench.field.work = .asking
    try await bench.says("Wait")
    #expect(bench.field.stopped.isEmpty)
    #expect(bench.field.reviewed == ["Stop.", "Stop at the bakery", "Wait"])
    for word in ["Stop", "Cancel."] { try await bench.says(word) }
    try await eventually("a hard word did not go") { bench.field.stopped == ["Stop", "Cancel."] }
  }

  @Test func withoutALinkNothingWaitsToStopLater() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    (bench.field.work, bench.field.hasLink) = (.atWork, false)
    try await bench.says("Stop")
    try await eventually("nobody says so") { bench.talk.note == .notStopped }
    #expect(bench.field.text.isEmpty && bench.field.stopped.isEmpty)
  }
}
