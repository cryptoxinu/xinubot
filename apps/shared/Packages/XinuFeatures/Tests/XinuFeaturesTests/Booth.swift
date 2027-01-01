import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSpeech
import XinuSpeechTesting
import XinuStore
import XinuSync

@testable import XinuFeatures

/// A talk of the invented daemon with a microphone that hears what the test says.
@MainActor
final class Booth {
  let demo: Demo
  let workspace: Workspace
  let model: ThreadModel
  let input = FakeSpeechInput()
  let output = FakeSpeechOutput()
  /// The microphone and the voice of a live talk.
  let room = FakeSpeechInput()
  let aloud = FakeSpeechOutput()
  let audio = FakeAudio()
  let voice: Voice
  private var works: [Task<Void, Never>] = []

  /// `demo` is one device of several on the same daemon. Without it there is only this one.
  init(_ demo: Demo? = nil) async throws {
    if let demo {
      await demo.client.start()
      guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
      try await eventually("the link is live") { workspace.link.isLive }
      (self.demo, self.workspace) = (demo, workspace)
    } else {
      (self.demo, workspace) = try await open()
    }
    var found: ThreadId?
    for await content in workspace.store.observeRoster() {
      found = content.threads.first { $0.thread.bot == "poppy" }?.id
      if found != nil { break }
    }
    let model = ThreadModel(try #require(found), workspace: workspace)
    self.model = model
    let defaults = try #require(UserDefaults(suiteName: "voice-\(UUID().uuidString)"))
    voice = Voice(
      TalkGear(
        input: input, output: output, voices: output, audio: audio, microphone: audio,
        openSettings: {}, live: LiveGear(input: room, output: aloud)),
      TalkSettings(device: workspace.deviceId, defaults: defaults), workspace.deviceId)
    works.append(Task { await model.follow() })
    try await eventually("loaded") { model.isLoaded && model.content.thread != nil }
    voice.open(model)
    voice.hear()
  }

  func leave() {
    voice.close(model)
    for work in works { work.cancel() }
  }

  /// One whole turn: the button, the words, the button.
  func say(_ words: String) async throws {
    voice.talk.toggle()
    try await eventually("it listens") { self.voice.talk.state == .listening }
    input.hears(words)
    try await eventually("it is heard") { self.voice.talk.heard.stable == words }
    voice.talk.toggle()
    try await eventually("the turn is over") { !self.voice.talk.state.isHearing }
  }

  func said() async -> [MessageRecord] {
    let id = model.id
    return await demo.daemon.messages.filter { $0.threadId == id && $0.role == .owner }
  }

  /// The words of a turn that is not over, which only this device has.
  func aside() async throws -> String {
    try await workspace.store.composer(Dictated.place(for: model.id)).text.text
  }

  /// The run that the daemon named for the last message from here.
  func run() async -> RunId? {
    let op = await said().last { $0.deviceId == workspace.deviceId }?.clientOpId
    return op.flatMap { workspace.live.runs[$0] }
  }

  func reply(_ words: String) -> Bool { count(words) > 0 }

  /// How often the bot has answered to these words.
  func replies(_ words: String) -> Int { count("Noted: \(words)") }

  private func count(_ words: String) -> Int {
    model.content.messages.count { message in
      message.role == .bot
        && message.blocks.contains {
          if case .text(let text) = $0 { text.text == words } else { false }
        }
    }
  }
}
