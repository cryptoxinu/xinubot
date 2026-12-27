import Foundation
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

/// A lock, sleep, a closed lid, another app in front, a call, a lost microphone: the words stay, and nothing is sent.
@MainActor
@Suite struct InterruptionTests {
  enum Way: String, CaseIterable, Sendable {
    case leaves, call, otherApp, leftFront, lostInput, brokenStream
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
    case .leftFront: bench.audio.happens(.leftFront)
    case .lostInput: bench.audio.happens(.inputLost)
    case .brokenStream: bench.input.breaks()
    }
    try await eventually("it goes on") { bench.talk.state == .failed(.interrupted) }
    try await bench.isQuiet()
    #expect(bench.field.reviewed == ["Tell them"] && bench.field.sent.isEmpty)
    #expect(!bench.talk.isLeaving)
  }

  @Test func anotherMicrophoneIsNoReasonToEnd() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.listens()
    bench.audio.happens(.inputChanged)
    bench.input.hears("Still here")
    try await eventually("the words did not come") { bench.field.text == "Still here" }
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

  @Test func aReplyIsReadOnWhileAnotherAppIsInFront() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.output.holds()
    bench.talk.read([line("One."), line("Two.")])
    try await eventually("nothing is said") { bench.output.said == ["One."] }
    bench.audio.happens(.leftFront)
    bench.output.ends()
    try await eventually("it fell silent") { bench.output.said == ["One.", "Two."] }
    bench.output.ends()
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
    try await eventually("the words did not come") { bench.field.text == "For the first" }
    let other = FakeField()
    bench.talk.turn(to: other)
    #expect(bench.talk.state == .idle && bench.field.reviewed == ["For the first"])
    try await bench.isQuiet()
    #expect(other.text.isEmpty)
  }
}
