import Foundation
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

@MainActor
@Suite struct RouteChangeTests {
  @Test(arguments: [TalkValues.SpeakReplies.headphones, .always])
  func withoutHeadphonesTheReplyEndsAndNeverMovesOver(when: TalkValues.SpeakReplies) async throws {
    let bench = try await Bench { $0.speakReplies = when }
    defer { bench.end() }
    bench.output.holds()
    bench.talk.read([line("One."), line("Two.")])
    try await eventually("nothing is said") { bench.talk.state == .speaking(messageId: "msg_a") }
    bench.audio.headphones(false)
    try await eventually("it speaks on") { bench.output.stops == 1 && bench.talk.state == .idle }
    bench.talk.read([line("Three.")])
    #expect(bench.output.said == ["One."] && bench.talk.isSilenced)
    // The next turn is read again.
    try await bench.says("And now?")
    #expect(!bench.talk.isSilenced)
  }

  @Test func aLoudspeakerIsUsedOnlyWhenTheOwnerSaidSo() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.audio.headphones(false)
    bench.talk.read([line("Private.")])
    #expect(bench.output.said.isEmpty && !bench.talk.mayRead)
    bench.settings.values.speakReplies = .always
    bench.talk.read([line("For the room.")])
    try await eventually("nothing is said") { bench.output.said == ["For the room."] }
    bench.settings.values.speakReplies = .off
    #expect(!bench.talk.mayRead)
  }

  @Test func theOwnerEndsItAndTheRestIsNotRead() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.output.holds()
    bench.talk.read([line("One."), line("Two.")])
    try await eventually("nothing is said") { bench.output.said == ["One."] }
    bench.talk.stopSpeaking()
    #expect(bench.talk.state == .idle)
    try await eventually("the voice goes on") { bench.output.stops == 1 }
    bench.talk.read([line("Three.")])
    #expect(bench.output.said == ["One."])
  }

  @Test func whoeverSpeaksIsNotSpokenTo() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.output.holds()
    bench.talk.read([line("One."), line("Two.")])
    try await eventually("nothing is said") { bench.output.said == ["One."] }
    try await bench.listens()
    #expect(bench.output.stops == 1 && !bench.audio.isSpeaking && bench.audio.isListening)
    bench.talk.read([line("Three.")])
    #expect(bench.output.said == ["One."])
  }

  @Test func oneSentenceFollowsTheOther() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.talk.read([line("One.")])
    bench.talk.read([line("Two."), line("Three.")])
    try await eventually("not all is said") { bench.output.said == ["One.", "Two.", "Three."] }
    try await eventually("the sound is not given back") {
      bench.talk.state == .idle && !bench.audio.isSpeaking
    }
  }

  @Test func withoutAVoiceTheReplyStaysOnTheScreen() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.output.hasNoVoice()
    bench.talk.read([line("One."), line("Two.")])
    try await eventually("nobody says so") { bench.talk.note == .noVoice }
    try await eventually("it goes on") { bench.talk.state == .idle }
  }

  @Test func aSampleIsHeardAndLeavesTheRepliesAlone() async throws {
    let bench = try await Bench { $0.speakReplies = .off }
    defer { bench.end() }
    bench.output.holds()
    bench.talk.sample(
      SpokenText(text: "Hello.", locale: .current, messageId: "", voice: "one", rate: 1.5))
    try await eventually("nothing is said") { bench.output.sentences.first?.rate == 1.5 }
    #expect(bench.talk.sampling == "one")
    bench.talk.stopSpeaking()
    #expect(bench.talk.sampling == nil && !bench.talk.isSilenced)
  }
}
