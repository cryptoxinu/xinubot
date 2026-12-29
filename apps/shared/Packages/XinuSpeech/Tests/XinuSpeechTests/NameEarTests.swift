import Foundation
import Synchronization
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

private let bots = [
  WakeName(bot: "xinu", name: "Xinu"), WakeName(bot: "nova", name: "Nova"),
  WakeName(bot: "kim", name: "Nova Kim"), WakeName(bot: "al", name: "Al"),
  WakeName(bot: "penelope", name: "Penelope"),
]

@Suite struct WakeNameTests {
  @Test(arguments: [
    ("Xinu, when does the boat go?", "xinu", "when does the boat go?"),
    ("Hey Xinu when does the boat go?", "xinu", "when does the boat go?"),
    ("xinu", "xinu", ""),
    ("Good morning. Nova, read me the news.", "nova", "read me the news."),
    ("Nova Kim, are you there?", "kim", "are you there?"),
    // As an analyser writes a name that it does not know.
    ("Zeenu what is the time", "xinu", "what is the time"),
    ("Zee new, what is the time", "xinu", "what is the time"),
    ("Hey see new. What is the time", "xinu", "What is the time"),
    ("Penelopy, good night", "penelope", "good night"),
    ("Al, good night", "al", "good night"),
  ])
  func aNameAtTheBeginningWakes(_ said: String, _ bot: String, _ words: String) {
    #expect(WakeCall.find(bots, in: said) == WakeCall(bot: bot, words: words))
  }

  @Test(arguments: [
    "", "   ", "I told Xinu about the boat", "The list of Nova is long", "Xinu's list is long",
    "All of them", "Senior people", "Never mind", "Send you the list",
  ])
  func whoeverSpeaksAboutABotCallsNobody(_ said: String) {
    #expect(WakeCall.find(bots, in: said) == nil)
  }

  @Test func aNameOfSignsIsNoName() {
    #expect(WakeCall.find([WakeName(bot: "a", name: "⭐️")], in: "Hello there") == nil)
    #expect(WakeCall.find([], in: "Hello there") == nil)
    #expect(WakeCall.find([WakeName(bot: "a", name: "José 2")], in: "jose 2, hello")?.bot == "a")
  }
}

/// A room in which the test speaks. Each number is a word.
private final class Room: Sendable {
  let source = FakeMeetingSource()
  let writer = FakeNameWriter([
    9_001: "Xinu", 9_002: "when", 9_003: "does the boat go", 9_004: "I", 9_005: "told",
    9_006: "Nova",
  ])
  let heard = Mutex<[String]>([])

  func listen() -> Task<WakeCall, any Error> {
    let ear = NameEar(source: source, writer: writer)
    return Task { [heard] in
      try await ear.next(of: bots, in: Locale(identifier: "en_US")) { bot in
        heard.withLock { $0.append(bot ?? "nobody") }
      }
    }
  }

  /// One word after the other, each for this long.
  func says(_ words: Int16..., for seconds: Double = 0.6) {
    for word in words {
      for _ in 0..<Int((seconds / 0.2).rounded()) { source.hears(word, for: 0.2, until: Date()) }
    }
  }
  func isQuiet(_ seconds: Double) { says(0, for: seconds) }
}

@MainActor @Suite(.timeLimit(.minutes(2))) struct NameEarTests {
  private func opened() async throws -> (Room, Task<WakeCall, any Error>) {
    let room = Room()
    let ear = room.listen()
    try await eventually("the microphone is on") { room.source.isOn }
    #expect(room.source.starts == [[.room]], "what the Mac plays is not listened to")
    return (room, ear)
  }

  @Test func nothingIsWrittenDownWhileNobodySpeaks() async throws {
    let (room, ear) = try await opened()
    room.isQuiet(60)
    room.says(9_001)
    try await eventually("the name is heard") { room.heard.withLock { $0 } == ["xinu"] }
    #expect(room.writer.writes == 1, "a minute of quiet cost nothing")
    #expect(room.writer.names.contains("Xinu"))
    room.isQuiet(3)
    #expect(try await ear.value == WakeCall(bot: "xinu"))
    #expect(!room.source.isOn, "the microphone is free for the talk")
  }

  @Test func theWordsAfterTheNameComeWithIt() async throws {
    let (room, ear) = try await opened()
    room.isQuiet(1)
    room.says(9_001)
    try await eventually("the name is heard") { !room.heard.withLock { $0.isEmpty } }
    // A breath after the name is no end.
    room.isQuiet(1)
    room.says(9_002, 9_003)
    try await eventually("all of it is written") { room.writer.heard >= 14 }
    room.isQuiet(2)
    #expect(try await ear.value == WakeCall(bot: "xinu", words: "when does the boat go"))
    #expect(room.heard.withLock { $0 } == ["xinu"], "it says so once")
    #expect(room.writer.writes == 1)
  }

  @Test func aTalkOfOthersIsForgottenAfterAFewSeconds() async throws {
    let (room, ear) = try await opened()
    room.says(9_004, 9_005, 9_001)
    // They speak on for a while.
    for _ in 0..<10 { room.says(9_004, 9_005) }
    try await eventually("it stopped writing") {
      room.writer.writes == 1 && !room.writer.isWriting
    }
    #expect(room.writer.heard < 40, "not all of it")
    #expect(room.heard.withLock { $0.isEmpty })
    // After a pause it hears the next one.
    room.isQuiet(1)
    room.says(9_006)
    try await eventually("the name is heard") { room.heard.withLock { $0 } == ["nova"] }
    room.isQuiet(3)
    #expect(try await ear.value.bot == "nova")
  }

  @Test func aShortWordOfSomebodyEndsNothing() async throws {
    let (room, ear) = try await opened()
    room.says(9_004)
    room.isQuiet(3)
    try await eventually("it stopped writing") {
      room.writer.writes == 1 && !room.writer.isWriting
    }
    #expect(room.source.isOn && !ear.isCancelled)
    room.says(9_001)
    room.isQuiet(4)
    #expect(try await ear.value.bot == "xinu")
  }

  @Test func aNameThatWasNoneAfterAllIsTakenBack() async throws {
    let (room, ear) = try await opened()
    // The analyser first takes it for a name, and hears better with the next word.
    room.writer.corrects("Xinu", to: "Sinners")
    room.says(9_001)
    try await eventually("the name is heard") { room.heard.withLock { $0 } == ["xinu"] }
    room.says(9_002)
    room.isQuiet(3)
    try await eventually("it is taken back") { room.heard.withLock { $0 } == ["xinu", "nobody"] }
    #expect(room.source.isOn)
    ear.cancel()
  }

  @Test func whoeverSwitchesItOffTakesTheMicrophoneAway() async throws {
    let (room, ear) = try await opened()
    room.says(9_004)
    ear.cancel()
    await #expect(throws: (any Error).self) { try await ear.value }
    #expect(!room.source.isOn)
    try await eventually("nobody writes") { !room.writer.isWriting }
  }

  @Test func soundThatBreaksOffIsAFailure() async throws {
    let (room, ear) = try await opened()
    room.source.breaksOff()
    await #expect(throws: NameEar.Problem.self) { try await ear.value }
  }
}
