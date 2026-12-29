import Foundation
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

/// One device with a live talk on it.
@MainActor
struct LiveBench {
  let input = FakeSpeechInput()
  let output = FakeSpeechOutput()
  let audio: FakeAudio
  let field = FakeField()
  let clock = HandClock()
  let talk: Talk
  let live: LiveTalk
  private let following: Task<Void, Never>

  init(audio: FakeAudio = FakeAudio()) async throws {
    let settings = TalkSettings(device: "dev_a", defaults: try scratch())
    let talk = Talk(
      input: input, output: output, audio: audio, microphone: audio, settings: settings,
      clock: clock)
    let live = LiveTalk(
      input: input, output: output, audio: audio, talk: talk, settings: settings, clock: clock)
    (self.audio, self.talk, self.live) = (audio, talk, live)
    talk.turn(to: field)
    following = Task { await live.follow() }
    try await eventually("nobody listens to what happens to the sound") { audio.hasListener }
  }

  func begins() { live.begin(with: field) { Self.own($0) } }

  func listens() async throws {
    begins()
    try await eventually("it does not listen") { live.state == .listening }
  }

  /// Everything that was heard since the microphone is on, as the analyser gives it.
  func hears(_ stable: String, _ tentative: String = "") { input.hears(stable, tentative) }

  /// Lets this time pass once somebody waits for it.
  func passes(_ time: Duration) async throws {
    try await eventually("nobody waits for \(time)") { clock.left.contains(time) }
    clock.pass(time)
  }

  /// The owner says it, and pauses.
  func asks(_ words: String, after before: String = "") async throws {
    let count = field.sent.count
    hears(before + words)
    try await eventually("it is not heard") { live.said.hasSuffix(words) }
    try await passes(LiveTalk.pause)
    try await eventually("it is not sent") { field.sent.count == count + 1 }
  }

  func isQuiet() async throws {
    try await eventually("the microphone is still on") {
      !input.isOn && audio.speaksInCall == nil
    }
  }

  func end() {
    following.cancel()
    live.leave()
    talk.turn(to: nil)
  }

  static func own(_ words: String) -> SpokenText {
    SpokenText(text: words, locale: Locale(identifier: "en_US"), messageId: "own")
  }
}

@MainActor @Suite struct LiveTalkTests {
  @Test func whatIsSaidGoesAtAPauseAndTheAnswerIsSpoken() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    #expect(bench.audio.speaksInCall == true)
    bench.hears("When does", " the boat")
    try await eventually("it is not shown") { bench.live.said == "When does the boat" }
    #expect(bench.field.sent.isEmpty)
    bench.hears("When does the boat", " leave?")
    try await eventually("it is not shown") { bench.live.said == "When does the boat leave?" }
    try await bench.passes(LiveTalk.pause)
    try await eventually("it is not sent") {
      bench.field.sent == ["When does the boat leave?"] && bench.live.state == .thinking
    }
    #expect(bench.live.said.isEmpty)
    // The clock runs from the last word of the owner to the first one of the bot.
    bench.clock.pass(.milliseconds(300))
    bench.live.read([line("At noon."), line("It is full.")])
    try await eventually("it is not spoken") { bench.output.said == ["At noon.", "It is full."] }
    #expect(bench.live.firstWord == LiveTalk.pause + .milliseconds(300))
    try await eventually("it does not listen again") { bench.live.state == .listening }
    try await bench.asks(" And back?", after: "When does the boat leave?")
    #expect(bench.field.sent.last == "And back?")
  }

  @Test func whoeverSpeaksSilencesTheBotAndHearsNoMoreOfThatAnswer() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("Tell me about the boat.")
    bench.output.holds()
    bench.live.read([line("It is old."), line("It is blue.")])
    try await eventually("nothing is said") {
      bench.live.isSpeaking && !bench.output.said.isEmpty
    }
    bench.input.isLoud(true)
    try await eventually("it speaks on") { bench.output.isHeld }
    bench.hears("Tell me about the boat. No, the train")
    try await eventually("it is not heard") {
      bench.live.said.contains("No, the train") && bench.output.stops == 1
    }
    #expect(!bench.live.isSpeaking)
    bench.live.read([line("It has two masts.")])
    #expect(bench.output.said == ["It is old."])
    bench.input.isLoud(false)
    try await bench.passes(LiveTalk.pause)
    try await eventually("it is not sent") { bench.field.sent.last == "No, the train" }
    bench.live.read([line("The train is red.")])
    try await eventually("the new answer is not read") {
      bench.output.said == ["It is old.", "The train is red."]
    }
  }

  /// The loudspeaker is beside the microphone.
  @Test func itsOwnWordsAreNobodysMessage() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("When?")
    bench.output.holds()
    bench.live.read([line("The boat leaves at noon.")])
    try await eventually("nothing is said") {
      bench.live.isSpeaking && !bench.output.said.isEmpty
    }
    bench.hears("When?", " the boat lea")
    try await eventually("it does not wait") { bench.output.isHeld }
    try await bench.passes(LiveTalk.doubt)
    try await eventually("it does not go on") { !bench.output.isHeld }
    #expect(bench.live.isSpeaking && bench.live.said.isEmpty && bench.output.stops == 0)
    bench.output.ends()
    try await eventually("it does not listen") { bench.live.state == .listening }
    #expect(bench.field.sent == ["When?"])
  }

  @Test func aCoughHoldsItUpForAMoment() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("When?")
    bench.output.holds()
    bench.live.read([line("At noon.")])
    try await eventually("nothing is said") {
      bench.live.isSpeaking && !bench.output.said.isEmpty
    }
    bench.input.isLoud(true)
    try await eventually("it does not wait") { bench.output.isHeld }
    bench.input.isLoud(false)
    try await bench.passes(LiveTalk.doubt)
    try await eventually("it does not go on") { !bench.output.isHeld }
    #expect(bench.output.stops == 0 && bench.live.isSpeaking)
  }

  @Test func aVoiceThatGoesOnSilencesItBeforeAWordIsKnown() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("When?")
    bench.output.holds()
    bench.live.read([line("At noon.")])
    try await eventually("nothing is said") {
      bench.live.isSpeaking && !bench.output.said.isEmpty
    }
    bench.input.isLoud(true)
    try await eventually("it does not wait") { bench.output.isHeld }
    try await bench.passes(LiveTalk.doubt)
    try await eventually("it speaks on") { bench.output.stops == 1 && !bench.live.isSpeaking }
  }

  @Test func aStopInTheRoomSilencesOnlyTheVoice() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    bench.audio.headphones(false)
    try await bench.listens()
    bench.field.work = .atWork
    bench.output.holds()
    bench.live.read([LiveBench.own("The boat leaves at noon.")])
    try await eventually("it speaks") { bench.live.isSpeaking }
    bench.hears("Cancel.")
    try await eventually("silent") { bench.output.stops == 1 && !bench.live.said.isEmpty }
    try await bench.passes(LiveTalk.pause)
    try await eventually("the turn ends") { bench.live.said.isEmpty }
    #expect(bench.field.stopped.isEmpty && bench.field.sent.isEmpty)
    #expect(bench.live.offersStop)
    await bench.live.stopWork()
    #expect(bench.field.stopped == ["Stop"] && bench.field.stopSource == .button)
    #expect(!bench.live.offersStop)
  }

  @Test func aNameDoesNotAuthorizeAStopAndTheButtonNeverFollowsAnotherRun() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    bench.field.work = .atWork
    bench.live.begin(with: bench.field, saying: "Cancel") { LiveBench.own($0) }
    try await eventually("a button") { bench.live.offersStop }
    bench.field.workId = "run_2"
    await bench.live.stopWork()
    #expect(bench.field.stopped.isEmpty && bench.field.sent.isEmpty)
  }

  @Test(arguments: [FakeSpeechInput.End.fails, .never])
  func interruptionBeforeTheFirstUpdateKeepsTheWords(_ end: FakeSpeechInput.End) async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.hearsLate("Book a seat")
    bench.input.finishes(with: end)
    bench.audio.call(true)
    if case .never = end { try await bench.passes(LiveTalk.shortSettle) }
    try await bench.isQuiet()
    #expect(bench.field.text == "Book a seat")
    #expect(bench.field.sent.isEmpty)
  }

  @Test func soundWithoutEvenAPartialCanBeRecoveredAfterACall() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.savesSound("Take the train")
    bench.input.finishes(with: .fails)
    bench.audio.call(true)
    try await eventually("the sound is offered") { bench.live.canRecover }
    try await bench.isQuiet()
    #expect(bench.field.text.isEmpty)
    await bench.live.recoverWords()
    await bench.live.recoverWords()
    #expect(bench.field.written == ["Take the train"] && bench.field.sent.isEmpty)
    #expect(!bench.input.isOn && bench.input.starts == 1)
  }

  @Test func stopEndsTheWorkAndIsNoMessage() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("Plan the way home.")
    bench.field.work = .atWork
    bench.hears("Plan the way home. Stop.")
    try await eventually("it is not heard") { !bench.live.said.isEmpty }
    try await bench.passes(LiveTalk.pause)
    try await eventually("it is not stopped") { bench.field.stopped == ["Stop."] }
    #expect(bench.field.sent == ["Plan the way home."] && bench.field.stopSource == .worn)
  }

  @Test func theLastWordsAreNotWaitedForWithoutEnd() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.neverSettles()
    bench.hears("Book a seat", " at noon")
    try await eventually("it is not heard") { bench.live.said == "Book a seat at noon" }
    try await bench.passes(LiveTalk.pause)
    try await bench.passes(LiveTalk.longestSettle)
    try await eventually("it is not sent") { bench.field.sent == ["Book a seat at noon"] }
  }

  /// The analyser took too long over the last words, and is certain of them only when they have long gone.
  @Test func aCorrectionInTheSameSoundIsNotAnotherTurn() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.neverSettles()
    bench.input.hears("", "send", span: 0..<900)
    try await eventually("a first guess") { bench.live.said == "send" }
    try await bench.passes(LiveTalk.pause)
    try await bench.passes(LiveTalk.longestSettle)
    try await eventually("it went") { bench.field.sent == ["send"] }
    bench.input.hears("", "yes please send", span: 0..<950)
    bench.input.hears("yes please send", span: 0..<960)
    bench.input.hears("yes please send another", span: 1300..<1900)
    try await eventually("a new turn") { bench.live.said.contains("another") }
    #expect(bench.live.said.trimmingCharacters(in: .whitespaces) == "another")
    bench.live.end()
    try await eventually("it ended") { bench.live.state == .off }
    #expect(bench.field.sent == ["send", "another"])
  }

  @Test func wordsThatWentEarlyGoOnlyOnce() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.neverSettles()
    bench.hears("Book a seat", " at noon")
    try await eventually("it is not heard") { bench.live.said == "Book a seat at noon" }
    try await bench.passes(LiveTalk.pause)
    try await bench.passes(LiveTalk.longestSettle)
    try await eventually("it is not sent") { bench.field.sent == ["Book a seat at noon"] }
    // The same words, one of them another by now, and some that are new.
    bench.hears("Book a seat", " at noon for")
    try await eventually("the new word is not heard") { bench.live.said == "for" }
    bench.hears("Book a seat at noon. For two", " people")
    try await eventually("the old words come again") { bench.live.said == "For two people" }
    try await bench.passes(LiveTalk.pause)
    try await bench.passes(LiveTalk.longestSettle)
    try await eventually("it is not sent") {
      bench.field.sent == ["Book a seat at noon", "For two people"]
    }
  }

  @Test func wordsThatWentEarlyAreNoMessageWhenTheyBecomeCertain() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.neverSettles()
    bench.hears("Book a seat", " at noon")
    try await eventually("it is not heard") { !bench.live.said.isEmpty }
    try await bench.passes(LiveTalk.pause)
    try await bench.passes(LiveTalk.longestSettle)
    try await eventually("it is not sent") { bench.field.sent.count == 1 }
    bench.hears("Book a seat", " at new")
    bench.hears("Book a seat at noon.")
    bench.live.end()
    try await eventually("it goes on") { bench.live.state == .off }
    #expect(bench.field.sent.count == 1 && bench.field.written.isEmpty)
  }

  @Test func thePauseStartsAtTheLastWordEvenWhenKeepingItTakesTime() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    // Saving the words occupies the main actor until the pause is already over.
    bench.field.onKeep = { [clock = bench.clock] in clock.pass(LiveTalk.pause) }
    bench.hears("Book a seat.")
    try await eventually("another pause was needed") { bench.field.sent == ["Book a seat."] }
  }

  @Test func withoutAConnectionItSaysSoAndKeepsWhatIsSaid() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.live.link(isLive: false)
    #expect(bench.live.note == nil, "a moment is not worth a word")
    try await bench.passes(LiveTalk.shortGap)
    try await eventually("it says nothing") {
      bench.output.said == [LiveLines().noConnection] && bench.live.note == .noConnection
    }
    try await eventually("it does not listen") { bench.live.state != .speaking(messageId: "own") }
    try await bench.asks("Book a seat.")
    #expect(bench.field.sent == ["Book a seat."])
    #expect(bench.live.note == .noConnection)
    bench.live.link(isLive: true)
    #expect(bench.live.note == nil && bench.live.isOn)
  }

  @Test func wordsFromBeforeItBeganGoFirst() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    bench.live.begin(with: bench.field, saying: "when does the boat go") { LiveBench.own($0) }
    try await eventually("they are sent") { bench.field.sent == ["when does the boat go"] }
    #expect(bench.field.heard == [.name])
    try await eventually("it waits for the answer") { bench.live.state == .thinking }
    try await bench.asks("And the train?")
    #expect(bench.field.sent.count == 2)
  }

  @Test func wordsFromBeforeItBeganAreNotLostWithTheMicrophone() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    bench.input.failsToStart()
    bench.live.begin(with: bench.field, saying: "when does the boat go") { LiveBench.own($0) }
    try await eventually("they stand in the field") {
      bench.field.text == "when does the boat go"
    }
    #expect(bench.field.sent.isEmpty && !bench.live.isOn)
  }

  @Test func aCallTakesTheSoundAndLosesNoWord() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.hears("Book a seat for")
    try await eventually("it is not heard") { !bench.live.said.isEmpty }
    bench.audio.call(true)
    try await eventually("it goes on") { bench.live.state == .held(.inCall) }
    #expect(bench.field.written == ["Book a seat for"] && bench.field.sent.isEmpty)
    #expect(bench.live.note == .inField)
    try await bench.isQuiet()
    bench.live.goOn()
    #expect(bench.live.state == .held(.inCall))
    bench.audio.call(false)
    bench.live.goOn()
    try await eventually("it does not listen") { bench.live.state == .listening }
  }

  @Test func whatWasForTheEarsIsNotFinishedInTheRoom() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("What did the doctor say?")
    bench.output.holds()
    bench.live.read([line("One."), line("Two.")])
    try await eventually("nothing is said") {
      bench.live.isSpeaking && !bench.output.said.isEmpty
    }
    bench.audio.headphones(false)
    try await eventually("it speaks on") {
      bench.output.stops == 1 && bench.live.note == .outLoud
    }
    #expect(bench.output.said == ["One."] && bench.live.isHearing)
  }

  /// Nothing sounds at this moment, and the next sentence is on its way.
  @Test func whatWasForTheEarsStaysSilentBetweenTwoSentences() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("What did the doctor say?")
    bench.live.read([line("One.")])
    try await eventually("nothing is said") {
      bench.output.said == ["One."] && !bench.live.isSpeaking
    }
    bench.audio.headphones(false)
    try await eventually("it does not say why") { bench.live.note == .outLoud }
    bench.live.read([line("Two.")])
    bench.live.look(isOver: true)
    try await eventually("it does not listen") { bench.live.state == .listening }
    #expect(bench.output.said == ["One."])
    // The next question is asked in the room, and its answer is for the room.
    try await bench.asks(" When is it?", after: "What did the doctor say?")
    bench.live.read([line("At noon.")])
    try await eventually("it is not read") { bench.output.said == ["One.", "At noon."] }
  }

  @Test func theAnswerToAQuestionForTheEarsDoesNotBeginInTheRoom() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("What did the doctor say?")
    bench.audio.headphones(false)
    try await eventually("it does not say why") { bench.live.note == .outLoud }
    bench.live.read([line("One.")])
    #expect(bench.output.said.isEmpty && !bench.live.isSpeaking)
  }

  @Test func aMessageSaysHowItWasHeard() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("One.")
    bench.audio.headphones(false)
    try await bench.asks(" Two.", after: "One.")
    bench.audio.plays(over: .unsure(SoundDevice(id: "x", name: "Kitchen")))
    try await bench.asks(" Three.", after: "One. Two.")
    bench.audio.headphones(true)
    bench.audio.hearsTheRoom()
    try await bench.asks(" Four.", after: "One. Two. Three.")
    #expect(bench.field.heard == [.worn, .open, .open, .open])
  }

  @Test func whoeverEndsItInTheMiddleOfASentenceSendsIt() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.hears("Book a", " seat")
    try await eventually("it is not heard") { bench.live.said == "Book a seat" }
    bench.live.end()
    try await eventually("it goes on") { bench.live.state == .off }
    #expect(bench.field.sent == ["Book a seat"])
    try await bench.isQuiet()
  }

  /// Nothing of it was in an update yet.
  @Test func wordsRightBeforeTheEndAreSent() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.hearsLate("Book a seat")
    bench.live.end()
    #expect(!bench.live.isHearing)
    try await eventually("it goes on") { bench.live.state == .off }
    #expect(bench.field.sent == ["Book a seat"])
    try await bench.isQuiet()
  }

  @Test(arguments: [.inCall, .interrupted, nil] as [LiveTalk.Hold?])
  func wordsRightBeforeALockOrACallStandInTheField(why: LiveTalk.Hold?) async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.hears("Book a")
    try await eventually("it is not heard") { !bench.live.said.isEmpty }
    bench.input.hearsLate(" seat")
    switch why {
    case .inCall?: bench.audio.call(true)
    case .some: bench.audio.happens(.interrupted)
    case nil: bench.audio.leaves(.locked)
    }
    try await eventually("the last word is lost") { bench.field.text == "Book a seat" }
    #expect(bench.field.sent.isEmpty)
    try await bench.isQuiet()
  }

  @Test func leavingTheTalkSendsNothingAndLosesNothing() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.hears("Book a seat")
    try await eventually("it is not heard") { !bench.live.said.isEmpty }
    bench.live.leave()
    #expect(bench.live.state == .off && bench.field.written == ["Book a seat"])
    #expect(bench.field.sent.isEmpty)
    try await bench.isQuiet()
  }

  @Test func aPageOverTheTalkHoldsItAndAPauseOfTheOwnerStays() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.live.hold(.covered)
    #expect(bench.live.state == .held(.covered))
    try await bench.isQuiet()
    bench.live.uncover()
    try await eventually("it does not listen") { bench.live.state == .listening }
    bench.live.hold(.byOwner)
    bench.live.hold(.covered)
    bench.live.uncover()
    #expect(bench.live.state == .held(.byOwner))
  }

  @Test func aLockEndsIt() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.audio.leaves(.locked)
    try await eventually("it goes on") { bench.live.state == .off }
    try await bench.isQuiet()
  }

  @Test func whatCannotBeKeptStandsInTheField() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    bench.field.isFull = true
    bench.hears("Book a seat")
    try await eventually("it is not heard") { !bench.live.said.isEmpty }
    try await bench.passes(LiveTalk.pause)
    try await eventually("it is nowhere") { bench.field.written == ["Book a seat"] }
    try await eventually("it says nothing") { bench.live.note == .inField }
  }

  @Test func itAsksForTheMicrophoneFirstAndThenBegins() async throws {
    let bench = try await LiveBench(audio: FakeAudio(permission: .notAsked))
    defer { bench.end() }
    bench.begins()
    try await eventually("nobody asks") {
      bench.talk.question == .microphone && !bench.live.isOn
    }
    #expect(bench.input.starts == 0)
    await bench.talk.allowMicrophone()
    try await eventually("it does not listen") { bench.live.state == .listening }
  }

  @Test func aLongWayToTheAnswerIsNotSilent() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("Look through my mail.")
    try await bench.passes(LiveTalk.patience)
    try await eventually("it says nothing") { bench.output.said == [LiveLines().moment] }
    #expect(bench.live.firstWord == nil, "that is no answer")
    bench.live.read([line("There is one.")])
    try await eventually("it is not read") { bench.output.said.last == "There is one." }
    #expect(bench.live.firstWord != nil)
  }

  @Test func anAnswerWithoutWordsPointsToTheScreen() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("Show me the plan.")
    bench.live.look(isOver: false)
    #expect(bench.live.state == .thinking)
    bench.live.look(isOver: true)
    try await eventually("it says nothing") { bench.output.said == [LiveLines().onScreen] }
  }

  @Test func anAnswerThatIsTakenBackIsNotReadOn() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("When?")
    bench.output.holds()
    bench.live.read([line("At noon."), line("From pier two.")])
    try await eventually("nothing is said") {
      bench.live.isSpeaking && !bench.output.said.isEmpty
    }
    bench.live.takeBack()
    try await eventually("it speaks on") { bench.output.stops == 1 }
    bench.live.read([line("At one.")])
    try await eventually("it is not read") { bench.output.said == ["At noon.", "At one."] }
  }

  @Test func nobodyThereEndsIt() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.passes(LiveTalk.longestSilence)
    try await eventually("it listens on") { bench.live.state == .off }
    #expect(bench.live.note == .fellSilent)
    try await bench.isQuiet()
  }

  /// The owner has gone to another app, or away, while the bot is at work.
  @Test func nobodyThereEndsItAlsoWhileAnAnswerIsAwaited() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    try await bench.asks("Look through my mail.")
    bench.field.work = .atWork
    bench.audio.leaves(.behind)
    // The bot says twice that it is at work, and nobody says anything.
    try await bench.passes(LiveTalk.patience)
    try await eventually("it says nothing") { bench.output.said.count == 1 }
    try await bench.passes(LiveTalk.longWork - LiveTalk.patience)
    try await eventually("it says nothing") { bench.output.said.count == 2 }
    #expect(bench.live.isHearing)
    try await bench.passes(LiveTalk.longestSilence)
    try await eventually("it listens on") { bench.live.state == .off }
    #expect(bench.live.note == .fellSilent && bench.field.stopped.isEmpty)
    try await bench.isQuiet()
  }

  @Test func theAnalyserMayBreakOffTwiceAndNoMore() async throws {
    let bench = try await LiveBench()
    defer { bench.end() }
    try await bench.listens()
    for starts in 2...3 {
      bench.input.breaks()
      try await eventually("it does not try again") {
        bench.input.starts == starts && bench.live.state == .listening
      }
    }
    bench.input.breaks()
    try await eventually("it goes on for ever") { bench.live.state == .failed(.interrupted) }
    try await bench.isQuiet()
  }
}

@Suite struct SaidAgainTests {
  @Test(arguments: [
    ("at noon", 2, 2), ("at noon for two", 2, 2), ("at", 1, 1), ("at nine for two", 2, 2),
    ("", 0, 0), ("in noon tomorrow", 2, 2),
  ])
  func itFindsTheWordsThatWentAlready(words: String, count: Int, passed: Int) {
    let again = SaidAgain(words.split(separator: " ").map(String.init), after: ["at", "noon"])
    #expect(again.count == count && again.passed == passed)
  }
}

@Suite struct OwnVoiceTests {
  @Test(arguments: [
    ("the boat leaves", true), ("The boat lea", true), ("leaves at noon", true),
    ("no wait", false), ("the train leaves", false), ("the boat leaves at noon and then", false),
    ("", false),
  ])
  func itKnowsItsOwnWords(heard: String, isOwn: Bool) {
    #expect(OwnVoice.isOwn(heard, of: ["The boat leaves at noon."]) == isOwn)
  }
}

@Suite struct VoiceLevelTests {
  private static let rate = 16_000.0
  private static func sound(_ loud: Float, _ time: Double) -> [Float] {
    (0..<Int(rate * time)).map { $0.isMultiple(of: 2) ? loud : -loud }
  }
  /// What it says while this is heard in pieces of 50 ms.
  private static func told(_ level: inout VoiceLevel, _ loud: Float, _ time: Double) -> [Bool] {
    (0..<Int(time / 0.05)).compactMap { _ in level.take(sound(loud, 0.05), rate: rate) }
  }

  @Test func aVoiceBeginsAndEnds() {
    var level = VoiceLevel()
    #expect(Self.told(&level, 0.002, 1).isEmpty)
    #expect(Self.told(&level, 0.1, 0.5) == [true] && level.isOn)
    #expect(Self.told(&level, 0.002, 0.2).isEmpty, "a breath between two words")
    #expect(Self.told(&level, 0.1, 0.2).isEmpty)
    #expect(Self.told(&level, 0.002, 1) == [false])
  }

  @Test func aKnockIsNoVoice() {
    var level = VoiceLevel()
    _ = Self.told(&level, 0.002, 1)
    #expect(Self.told(&level, 0.3, 0.05).isEmpty && Self.told(&level, 0.002, 1).isEmpty)
  }

  @Test func aNoiseThatStaysIsTheRoom() {
    var level = VoiceLevel()
    _ = Self.told(&level, 0.05, 120)
    #expect(!level.isOn)
    #expect(Self.told(&level, 0.4, 0.5) == [true])
  }
}
