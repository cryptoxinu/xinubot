import Foundation
import Look
import SwiftUI
import Testing
import XinuSpeech
import XinuSpeechTesting

@testable import XinuFeatures

/// The field with the button and the line over it, and the page about talking, in each state in which they say
/// something else.
@MainActor @Suite struct TalkPictureTests {
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  nonisolated enum State: String, CaseIterable, Sendable {
    case idle, listening, long, leaving, microphone, denied, download, language, speakers,
      headphones
    case readAloud, unfinished, call
    case live, liveOffline, livePaused
  }

  private func looks(_ view: some View, _ name: String, _ size: DynamicTypeSize) {
    let problems = LookPicture.check(
      view, "talk-\(name)-\(size == .large ? "usual" : "largest")", size: size, hasField: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func reach(_ state: State, _ booth: Booth) async throws {
    let (talk, input, audio) = (booth.voice.talk, booth.input, booth.audio)
    func ends(_ what: Comment, _ isSo: @MainActor (TalkPrompt?) -> Bool) async throws {
      try await eventually(what) { isSo(TalkPrompt.now(booth.voice)) }
    }
    switch state {
    case .idle: break
    case .listening, .long:
      talk.toggle()
      try await eventually("it listens") { talk.state == .listening }
      let few = "Book two seats on the boat"
      let words = state == .long ? Array(repeating: few, count: 12).joined(separator: ", ") : few
      input.hears(words, " at noon")
      try await ends("it is heard") { $0 == .hearing(words + " at noon") }
    case .leaving:
      booth.voice.settings.values.sendOnRelease = true
      try await booth.say("Book two seats on the boat at noon")
      try await ends("it leaves") { if case .leaving = $0 { true } else { false } }
    case .microphone, .denied:
      audio.permits(state == .denied ? .denied : .notAsked)
      talk.toggle()
      try await ends("it says why") {
        $0 == (state == .denied ? .failed(.microphoneDenied) : .microphone)
      }
    case .download:
      input.answers(.needsDownload(bytes: 180_000_000))
      talk.toggle()
      try await ends("it asks") { $0 == .download(bytes: 180_000_000) }
    case .language:
      input.answers(.unsupportedLocale)
      talk.toggle()
      try await ends("it says so") { $0 == .failed(.languageUnsupported) }
    case .headphones, .readAloud, .speakers:
      if state != .readAloud {
        audio.plays(over: .unsure(SoundDevice(id: "aa", name: "Kitchen sound")))
        booth.voice.reads(.headphones)
      }
      try await booth.say("When does the boat leave?")
      await booth.model.send()
      try await ends("it asks") { _ in
        booth.voice.hear()
        return state == .readAloud ? booth.voice.asksToRead : booth.voice.asksWorn != nil
      }
      if state == .speakers, let device = booth.voice.asksWorn {
        booth.voice.says(isWorn: false, device)
      }
      try await eventually("it is quiet") { !talk.state.isSpeaking }
    case .unfinished:
      input.finishes(with: .fails)
      talk.toggle()
      try await eventually("it listens") { talk.state == .listening }
      input.hears("Book two seats", " on the")
      try await ends("it is heard") { $0 == .hearing("Book two seats on the") }
      talk.toggle()
      try await ends("it says so") { $0 == .failed(.unfinished) }
    case .live, .liveOffline, .livePaused:
      let live = try #require(booth.voice.live)
      booth.voice.toggleLive()
      try await eventually("it listens") { live.isHearing }
      if state == .livePaused { live.hold(.byOwner) }
      if state == .liveOffline {
        live.link(isLive: false)
        // It also says it aloud, and is at work again after that.
        try await eventually("it has said so") {
          live.note == .noConnection && !booth.aloud.said.isEmpty && live.state == .thinking
        }
      }
    case .call:
      audio.call(true)
      try await ends("it says so") { $0 == .inCall }
    }
  }

  private func booth(_ state: State) async throws -> (Booth, Task<Void, Never>) {
    let booth = try await Booth()
    booth.voice.settings.values.language = "en-US"
    let following = Task { await booth.voice.talk.follow() }
    try await eventually("it follows") { booth.audio.hasListener }
    try await reach(state, booth)
    return (booth, following)
  }

  @Test(arguments: State.allCases, Self.sizes)
  func theFieldLooksAsDrawn(state: State, size: DynamicTypeSize) async throws {
    let (booth, following) = try await booth(state)
    defer {
      following.cancel()
      booth.leave()
    }
    let composer = Composer(
      model: booth.model, composer: booth.model.composer, botName: "Poppy", bots: [],
      dropped: .constant([]), kept: 0, openThread: { _ in }, didSend: {})
    looks(
      composer.environment(\.voice, booth.voice).padding(.vertical, Space.l), state.rawValue, size)
  }

  @Test(arguments: [State.idle, .headphones, .speakers], Self.sizes)
  func thePageLooksAsDrawn(state: State, size: DynamicTypeSize) async throws {
    let (booth, following) = try await booth(state)
    defer {
      following.cancel()
      booth.leave()
    }
    looks(
      TalkingPage(voice: booth.voice, bot: "poppy", name: "Poppy") {}, "page-\(state.rawValue)",
      size)
  }
}
