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
    try await eventually("the words did not come") { bench.field.kept == "Book a table" }
    #expect(bench.field.text.isEmpty, "other devices see the field")
    bench.talk.press()
    #expect(bench.talk.state == .finishing)
    bench.talk.release()
    try await eventually("nothing to look at") { bench.talk.state == .review("Book a table") }
    try await bench.isQuiet()
    #expect(bench.field.sent.isEmpty && bench.field.written == ["Book a table"])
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
    #expect(bench.field.kept == "Fly to " && bench.field.text.isEmpty)
    bench.input.hears("Fly to Lisbon")
    try await eventually("the words did not come") { bench.field.kept == "Fly to Lisbon" }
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
    try await eventually("the words did not come") { bench.field.kept == "Not this" }
    bench.talk.cancel()
    #expect(bench.talk.state == .idle && bench.field.text == "Already here")
    #expect(bench.field.kept.isEmpty)
    try await bench.isQuiet()
    bench.input.finishes(with: .never)
    try await bench.listens()
    bench.input.hears("Nor this")
    try await eventually("the words did not come") { bench.talk.heard.stable == "Nor this" }
    bench.talk.toggle()
    #expect(bench.talk.state == .finishing)
    bench.talk.cancel()
    #expect(bench.talk.state == .idle && bench.field.text == "Already here")
    try await bench.isQuiet()
    #expect(bench.field.sent.isEmpty && bench.field.written.isEmpty)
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
    #expect(bench.field.written == ["word word word word word word"])
  }

  /// "Stop" may be the beginning of "Stop at the bakery", so words that never became final decide nothing.
  @Test(
    arguments: [FakeSpeechInput.End.fails, .never],
    [("Call the ", "plumb"), ("Stop", " at"), ("Speak slower", " than")])
  func withoutTheLastWordsNothingIsDecided(
    end: FakeSpeechInput.End, words: (stable: String, tentative: String)
  ) async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    bench.field.work = .atWork
    bench.input.finishes(with: end)
    try await bench.listens()
    bench.input.hears(words.stable, words.tentative)
    try await eventually("the words did not come") { bench.talk.heard.stable == words.stable }
    bench.talk.toggle()
    if end == .never {
      try await eventually("nothing ends it") { bench.clock.left.contains(Talk.longestFinish) }
      bench.clock.pass(Talk.longestFinish)
    }
    try await eventually("nobody says so") { bench.talk.state == .failed(.unfinished) }
    try await bench.isQuiet()
    #expect(bench.field.written == [words.stable.trimmingCharacters(in: .whitespaces)])
    #expect(bench.field.stopped.isEmpty && bench.field.set.isEmpty && bench.field.sent.isEmpty)
    #expect(!bench.talk.isLeaving)
  }

  // MARK: One wish

  @Test func aSecondPressWhileItGetsReadyTakesItBack() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.input.holds()
    bench.talk.toggle()
    try await eventually("it does not begin") { bench.input.isStarting }
    #expect(bench.talk.state == .preparing)
    bench.talk.toggle()
    #expect(bench.talk.state == .idle)
    bench.input.goesOn()
    try await bench.isQuiet()
    #expect(bench.input.starts == 0, "the microphone was opened for nobody")
  }

  enum Gone: CaseIterable, Sendable { case away, otherTalk, letGo, call }

  /// Each of these comes while the microphone is being taken.
  @Test(arguments: Gone.allCases)
  func whoeverHasGoneMeanwhileIsNotListenedTo(gone: Gone) async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.input.holds()
    bench.talk.press()
    try await eventually("it does not begin") { bench.input.isStarting }
    bench.clock.pass(Talk.tap)
    try await Task.sleep(for: .milliseconds(20))
    let other = FakeField()
    switch gone {
    case .away: bench.audio.leaves()
    case .otherTalk: bench.talk.turn(to: other)
    case .letGo: bench.talk.release()
    case .call: bench.audio.call(true)
    }
    try await eventually("it goes on") { bench.talk.state != .preparing }
    bench.input.goesOn()
    try await bench.isQuiet()
    #expect(bench.input.starts == 0 && bench.talk.state != .listening)
    #expect(bench.field.kept.isEmpty && other.kept.isEmpty)
  }

  @Test func returnEndsTheListeningFirst() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.talk.finish()
    #expect(bench.talk.state == .idle)
    try await bench.listens()
    bench.input.hears("Good morning")
    try await eventually("the words did not come") { bench.field.kept == "Good morning" }
    bench.talk.finish()
    try await eventually("the turn is not over") { bench.talk.state == .review("Good morning") }
    #expect(bench.field.text == "Good morning" && bench.field.sent.isEmpty)
  }

  // MARK: Sending by itself

  @Test func whatGoesByItselfCanBeTakenBack() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("Good night")
    #expect(bench.talk.isLeaving && bench.field.sent.isEmpty)
    try await eventually("nothing waits") { bench.clock.left.contains(Talk.undo) }
    #expect(bench.field.kept == "Good night" && bench.field.text.isEmpty)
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

  @Test func whatCannotBeSentIsNotLost() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    bench.field.isFull = true
    try await bench.says("Good night")
    try await eventually("nothing waits") { bench.clock.left.contains(Talk.undo) }
    bench.clock.pass(Talk.undo)
    try await eventually("the words are lost") { bench.field.text == "Good night" }
    #expect(bench.field.sent.isEmpty)
  }

  @Test func theNextWordsDoNotTakeTheLastOnesAway() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("Good night")
    try await bench.says("and sleep well")
    #expect(bench.field.text == "Good night and sleep well" && bench.field.sent.isEmpty)
    #expect(!bench.talk.isLeaving)
  }

  enum Touch: CaseIterable, Sendable { case typed, attached, typedAndTakenAway }

  /// Whatever came into the field while somebody spoke, or before the words went, is not sent with them.
  @Test(arguments: Touch.allCases, [true, false])
  func whatCameMeanwhileEndsTheSendingByItself(touch: Touch, isLeaving: Bool) async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    func touches() {
      switch touch {
      case .typed: bench.field.types("From elsewhere.")
      case .attached: bench.field.attaches()
      case .typedAndTakenAway:
        bench.field.types("x")
        bench.field.types("")
      }
      bench.talk.touched()
    }
    if isLeaving {
      try await bench.says("Good night")
      try await eventually("nothing waits") { bench.clock.left.contains(Talk.undo) }
      touches()
    } else {
      try await bench.listens()
      bench.input.hears("Good night")
      try await eventually("the words did not come") { bench.field.kept == "Good night" }
      touches()
      bench.talk.toggle()
    }
    try await eventually("the words are not there") { bench.field.written == ["Good night"] }
    bench.clock.pass(Talk.undo)
    try await Task.sleep(for: .milliseconds(20))
    #expect(bench.field.sent.isEmpty && !bench.talk.isLeaving)
    #expect(bench.field.text == (touch == .typed ? "From elsewhere. Good night" : "Good night"))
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
    #expect(bench.field.written.isEmpty && bench.field.sent.isEmpty)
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
    #expect(bench.field.written == ["Stop.", "Stop at the bakery", "Wait"])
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
