import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuSpeechTesting

@testable import XinuSpeech

/// Waits until it is so. A state that never comes fails the test where it asks.
@MainActor
func eventually(
  _ what: Comment, sourceLocation: SourceLocation = #_sourceLocation, _ isSo: () -> Bool
) async throws {
  for _ in 0..<2000 {
    if isSo() { return }
    try await Task.sleep(for: .milliseconds(2))
  }
  Issue.record(what, sourceLocation: sourceLocation)
}

/// Its waits end when a test lets the time pass.
final class HandClock: Clock {
  struct Instant: InstantProtocol {
    var at: Duration
    func advanced(by duration: Duration) -> Instant { Instant(at: at + duration) }
    func duration(to other: Instant) -> Duration { other.at - at }
    static func < (left: Instant, right: Instant) -> Bool { left.at < right.at }
  }
  private struct Wait {
    let id: UUID
    let until: Duration
    let go: CheckedContinuation<Void, any Error>
  }
  private struct State {
    var at = Duration.zero
    var waits: [Wait] = []
  }
  private let state = Mutex(State())

  var now: Instant { Instant(at: state.withLock { $0.at }) }
  var minimumResolution: Duration { .zero }
  /// How long the waits still are, the shortest first.
  var left: [Duration] {
    state.withLock { state in state.waits.map { $0.until - state.at }.sorted() }
  }

  func sleep(until deadline: Instant, tolerance: Duration?) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { go in
        let due = state.withLock { state in
          guard deadline.at > state.at else { return true }
          state.waits.append(Wait(id: id, until: deadline.at, go: go))
          return false
        }
        if due { go.resume() } else if Task.isCancelled { cancel(id) }
      }
    } onCancel: {
      cancel(id)
    }
  }

  func pass(_ time: Duration) {
    let over = state.withLock { state in
      state.at += time
      let over = state.waits.filter { $0.until <= state.at }
      state.waits.removeAll { $0.until <= state.at }
      return over
    }
    for wait in over { wait.go.resume() }
  }

  private func cancel(_ id: UUID) {
    let gone = state.withLock { state in
      defer { state.waits.removeAll { $0.id == id } }
      return state.waits.first { $0.id == id }
    }
    gone?.go.resume(throwing: CancellationError())
  }
}

/// The field of a talk, as far as a turn by voice sees it, and the place beside it where the words of a turn wait.
@MainActor
final class FakeField: TurnSink {
  private(set) var text: String
  private(set) var kept = ""
  var work = TurnWork.nothing
  var workId: String? = "run_1"
  private(set) var stopSource: TextBlock.Heard?
  var hasLink = true
  /// The place for what is to be sent cannot be written.
  var isFull = false
  private(set) var sent: [String] = []
  private(set) var heard: [TextBlock.Heard] = []
  private(set) var stopped: [String] = []
  private(set) var written: [String] = []
  private(set) var set: [SaidSetting] = []
  private var wasEmpty = true
  private var edits = 0
  private var editsBefore = 0

  init(_ text: String = "") { self.text = text }

  /// Typed here, or come from another device.
  func types(_ text: String) {
    self.text = text
    edits += 1
  }
  /// A picture, a file or a quoted message.
  func attaches() { edits += 1 }

  var isUntouched: Bool { wasEmpty && edits == editsBefore }
  func begin() { (wasEmpty, editsBefore) = (text.isEmpty, edits) }
  var onKeep: (() -> Void)?
  func keep(_ words: String) {
    kept = words
    onKeep?()
  }
  func drop() { kept = "" }
  func write(_ words: String) {
    text = text.isEmpty ? words : text + " " + words
    written.append(words)
    kept = ""
  }
  func send(_ words: String, heard: TextBlock.Heard) async -> Bool {
    guard !isFull else { return false }
    sent.append(words)
    self.heard.append(heard)
    kept = ""
    return true
  }
  func stop(_ word: String, heard: TextBlock.Heard) async throws {
    guard hasLink else { throw CancellationError() }
    stopSource = heard
    stopped.append(word)
  }
  func took(setting words: String) -> Bool {
    guard let setting = SaidSetting(words) else { return false }
    set.append(setting)
    return true
  }
}

/// One device with a talk open on it.
@MainActor
struct Bench {
  let input = FakeSpeechInput()
  let output = FakeSpeechOutput()
  let audio: FakeAudio
  let field: FakeField
  let clock = HandClock()
  let settings: TalkSettings
  let talk: Talk
  private let following: Task<Void, Never>

  init(
    _ text: String = "", audio: FakeAudio = FakeAudio(),
    _ change: (inout TalkValues) -> Void = { _ in }
  ) async throws {
    let settings = TalkSettings(device: "dev_a", defaults: try scratch())
    change(&settings.values)
    let talk = Talk(
      input: input, output: output, audio: audio, microphone: audio, settings: settings,
      clock: clock)
    (self.audio, self.settings, self.talk, field) = (audio, settings, talk, FakeField(text))
    talk.turn(to: field)
    following = Task { await talk.follow() }
    try await eventually("nobody listens to what happens to the sound") { audio.hasListener }
  }

  /// A tap, and it listens.
  func listens() async throws {
    talk.toggle()
    try await eventually("it does not listen") { talk.state == .listening }
  }

  func says(_ words: String) async throws {
    try await listens()
    input.hears(words)
    try await eventually("the words did not come") { talk.heard.stable == words }
    talk.toggle()
    try await eventually("the turn is not over") { !talk.state.isHearing }
  }

  func isQuiet() async throws {
    try await eventually("the microphone is still on") { !input.isOn && !audio.isListening }
  }

  func end() {
    following.cancel()
    talk.turn(to: nil)
  }
}

/// Settings that no other test sees, and that are gone with it.
func scratch() throws -> UserDefaults {
  let name = "xinu.speech.\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: name))
  defaults.removePersistentDomain(forName: name)
  return defaults
}

func line(_ text: String) -> SpokenText {
  SpokenText(text: text, locale: Locale(identifier: "en_US"), messageId: "msg_a")
}
