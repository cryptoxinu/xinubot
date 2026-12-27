import Foundation
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

/// A lock, sleep, a closed lid, another app in front, a call, a lost microphone: the words stay, and nothing is sent.
@MainActor
@Suite struct InterruptionTests {
  enum Way: String, CaseIterable, Sendable {
    case leaves, call, otherApp, away, lostInput, brokenStream
  }

  @Test(arguments: Way.allCases)
  func theWordsStayAndNothingIsSent(way: Way) async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.listens()
    bench.input.hears("Tell them ", "about")
    try await eventually("the words did not come") { bench.talk.heard.tentative == "about" }
    switch way {
    case .leaves: bench.talk.leave()
    case .call: bench.audio.call(true)
    case .otherApp: bench.audio.happens(.interrupted)
    case .away: bench.audio.leaves()
    case .lostInput: bench.audio.happens(.inputLost)
    case .brokenStream: bench.input.breaks()
    }
    try await eventually("it goes on") { bench.talk.state == .failed(.interrupted) }
    try await bench.isQuiet()
    #expect(bench.field.written == ["Tell them"] && bench.field.sent.isEmpty)
    #expect(!bench.talk.isLeaving)
  }

  @Test func anotherMicrophoneIsNoReasonToEnd() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.listens()
    bench.audio.happens(.inputChanged)
    bench.input.hears("Still here")
    try await eventually("the words did not come") { bench.field.kept == "Still here" }
    #expect(bench.talk.state == .listening)
  }

  @Test func whatWasAboutToGoStays() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("Good night")
    try await eventually("nothing waits") { bench.clock.left.contains(Talk.undo) }
    bench.talk.leave()
    bench.clock.pass(Talk.undo)
    try await Task.sleep(for: .milliseconds(20))
    #expect(bench.field.sent.isEmpty && bench.field.text == "Good night")
  }

  @Test func aLockWhileItGetsReadyLetsGoOfTheMicrophone() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.talk.press()
    bench.talk.leave()
    try await bench.isQuiet()
    #expect(bench.talk.state == .failed(.interrupted))
  }

  @Test func aReplyDoesNotGoOnAfterALock() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.output.holds()
    bench.talk.read([line("One."), line("Two.")])
    try await eventually("nothing is said") { bench.output.said == ["One."] }
    bench.talk.leave()
    try await eventually("it speaks on") { bench.output.stops == 1 && !bench.audio.isSpeaking }
    bench.talk.read([line("Three.")])
    #expect(bench.output.said == ["One."] && !bench.talk.state.isSpeaking)
  }

  /// A lock, another app in front, sleep, or another account of the Mac.
  @Test(arguments: [Away.Reason.behind, .locked, .asleep, .otherAccount], [true, false])
  func whoeverIsAwayHearsNothingNowOrLater(reason: Away.Reason, isSpeaking: Bool) async throws {
    let bench = try await Bench { $0.speakReplies = .always }
    defer { bench.end() }
    if isSpeaking {
      bench.output.holds()
      bench.talk.read([line("One."), line("Two.")])
      try await eventually("nothing is said") { bench.output.said == ["One."] }
    }
    let before = bench.output.said
    bench.audio.leaves(reason)
    // Before the news of it has come, too.
    #expect(!bench.talk.mayRead)
    bench.talk.read([line("Three.")])
    bench.talk.sample(line("A sample."))
    try await eventually("it speaks on") { bench.talk.isSilenced && !bench.audio.isSpeaking }
    bench.talk.toggle()
    #expect(bench.talk.state == .idle && bench.input.starts == 0)
    bench.audio.returns()
    bench.talk.read([line("Four.")])
    try await Task.sleep(for: .milliseconds(20))
    #expect(bench.output.said == before)
    // The next turn is as always.
    try await bench.listens()
    #expect(!bench.talk.isSilenced)
  }

  @Test func eachReasonToBeAwayEndsByItself() {
    let away = Away(AudioEvents())
    away.begins(.behind)
    away.begins(.locked)
    away.ends(.behind)
    #expect(away.isAway)
    away.ends(.locked)
    #expect(!away.isAway)
    away.begins(.asleep)
    away.returns()
    #expect(!away.isAway)
  }

  @Test func duringACallNobodyListens() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.audio.call(true)
    try await eventually("it does not know of the call") { bench.talk.isInCall }
    bench.talk.toggle()
    #expect(bench.talk.state == .idle && bench.input.starts == 0)
    bench.audio.call(false)
    try await eventually("the call goes on") { !bench.talk.isInCall }
    try await bench.listens()
  }

  @Test func anotherTalkGetsNoWordsOfThisOne() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.listens()
    bench.input.hears("For the first")
    try await eventually("the words did not come") { bench.field.kept == "For the first" }
    let other = FakeField()
    bench.talk.turn(to: other)
    #expect(bench.talk.state == .idle && bench.field.written == ["For the first"])
    try await bench.isQuiet()
    #expect(other.text.isEmpty)
  }
}
