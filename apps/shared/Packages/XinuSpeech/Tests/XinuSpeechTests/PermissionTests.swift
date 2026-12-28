import Foundation
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

@MainActor
@Suite struct PermissionTests {
  @Test func theFirstPressSaysWhyBeforeTheSystemAsks() async throws {
    let bench = try await Bench(audio: FakeAudio(permission: .notAsked))
    defer { bench.end() }
    bench.talk.toggle()
    try await eventually("nobody says why") { bench.talk.question == .microphone }
    #expect(bench.audio.permission == .notAsked && bench.input.starts == 0)
    await bench.talk.allowMicrophone()
    // They meant to speak, so they need not press again.
    try await eventually("it does not listen") { bench.talk.state == .listening }
  }

  /// The question of the system can stand there for long.
  @Test(arguments: [true, false])
  func aYesThatComesLateOpensNoMicrophone(isOtherTalk: Bool) async throws {
    let bench = try await Bench(audio: FakeAudio(permission: .notAsked))
    defer { bench.end() }
    bench.audio.holdsAnswer()
    bench.talk.toggle()
    try await eventually("nobody says why") { bench.talk.question == .microphone }
    let asking = Task { await bench.talk.allowMicrophone() }
    try await eventually("the system does not ask") { bench.audio.isAsking }
    let other = FakeField()
    if isOtherTalk { bench.talk.turn(to: other) } else { bench.audio.leaves() }
    try await eventually("it did not hear of it") { isOtherTalk || bench.talk.isSilenced }
    bench.audio.returns()
    bench.audio.answers()
    await asking.value
    #expect(bench.talk.state == .idle && bench.input.starts == 0)
    #expect(bench.talk.note == (isOtherTalk ? nil : .allowed))
    // It listens after another press.
    try await bench.listens()
  }

  @Test func aNoIsKept() async throws {
    let bench = try await Bench(audio: FakeAudio(permission: .notAsked, allows: false))
    defer { bench.end() }
    bench.talk.toggle()
    try await eventually("nobody says why") { bench.talk.question == .microphone }
    await bench.talk.allowMicrophone()
    #expect(bench.talk.state == .failed(.microphoneDenied) && bench.talk.question == nil)
    bench.talk.toggle()
    try await eventually("it asks again") { bench.talk.state == .failed(.microphoneDenied) }
    #expect(bench.input.starts == 0)
  }

  @Test(arguments: [
    (SpeechAvailability.unsupportedLocale, TalkFailure.languageUnsupported),
    (.unsupportedDevice, .modelMissing), (.microphoneDenied, .microphoneDenied),
  ])
  func whatCannotBeSaysSo(is availability: SpeechAvailability, says: TalkFailure) async throws {
    let bench = try await Bench("Typed")
    defer { bench.end() }
    bench.input.answers(availability)
    bench.talk.toggle()
    try await eventually("nobody says so") { bench.talk.state == .failed(says) }
    #expect(bench.input.starts == 0 && !bench.audio.isListening && bench.field.text == "Typed")
  }

  @Test func aModelIsFetchedOnlyAfterAYes() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.input.answers(.needsDownload(bytes: 5))
    bench.talk.toggle()
    try await eventually("nobody asks") { bench.talk.question == .download(bytes: 5) }
    #expect(bench.input.starts == 0)
    bench.talk.startDownload()
    #expect(bench.talk.question == .downloading(0))
    bench.input.downloads(0.5)
    try await eventually("it stands still") { bench.talk.question == .downloading(0.5) }
    bench.input.downloads(1)
    try await eventually("it does not end") { bench.talk.note == .downloaded }
    #expect(bench.talk.question == nil && bench.input.starts == 0)
    try await bench.listens()
  }

  @Test func aDownloadThatFailsSaysSo() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.input.answers(.needsDownload(bytes: nil))
    bench.talk.toggle()
    try await eventually("nobody asks") { bench.talk.question == .download(bytes: nil) }
    bench.talk.startDownload()
    bench.input.failsToDownload()
    try await eventually("nobody says so") { bench.talk.note == .downloadFailed }
    #expect(bench.talk.question == nil)
  }

  @Test func aModelThatWentAwayIsAskedForAgain() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    try await bench.says("One")
    bench.input.answers(.needsDownload(bytes: nil))
    bench.talk.toggle()
    try await eventually("nobody asks") { bench.talk.question == .download(bytes: nil) }
  }

  @Test func aMicrophoneThatDoesNotStartSaysSo() async throws {
    let bench = try await Bench()
    defer { bench.end() }
    bench.input.failsToStart()
    bench.talk.toggle()
    try await eventually("nobody says so") { bench.talk.state == .failed(.audioUnavailable) }
    try await bench.isQuiet()
  }
}
