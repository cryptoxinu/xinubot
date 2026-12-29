import Foundation
import XinuProtocol
import XinuSpeech
import XinuStore
import XinuSync

/// Where the words of a turn go in one talk. Until the turn is over they lie in a place of their own on this device.
/// Then they are sent from there, or stand in the field and go the way of typed ones.
@MainActor
final class VoiceField: TurnSink {
  enum Problem: Error { case noConnection }

  let model: ThreadModel
  /// Whether the words were a setting of this device, which then holds.
  private let takesSetting: (String) -> Bool
  /// Called when a turn went by itself.
  var didSend: () -> Void = {}
  var didBegin: () -> Void = {}

  /// The owner's newest message when the last one went from here.
  private(set) var askedBefore: MessageId?

  private var wasEmpty = false
  private var editsBefore = 0
  private let place: ThreadId

  init(_ model: ThreadModel, takesSetting: @escaping (String) -> Bool) {
    self.model = model
    self.takesSetting = takesSetting
    place = Dictated.place(for: model.id)
    bringBack()
  }

  private var composer: ComposerState { model.composer }

  var workId: String? { model.content.run?.id }

  var work: TurnWork {
    guard let run = model.content.run, run.isActive else { return .nothing }
    return run.state == .needsOwner && run.needs == .question ? .asking : .atWork
  }

  /// Under the lock the words go together with what is secret, and never by themselves.
  var isUntouched: Bool {
    wasEmpty && !composer.isLocked && composer.edits == editsBefore && composer.other == nil
  }

  func begin() {
    didBegin()
    wasEmpty = !composer.holdsSend && composer.about == nil
    editsBefore = composer.edits
  }

  func keep(_ words: String) {
    composer.afterSaving { [place] in
      try? await $0.store.type(Self.unsent(words), in: place)
    }
  }

  func drop() { keep("") }

  /// The field is written down first, so there is no moment in which the words are nowhere.
  func write(_ words: String) {
    composer.add(spoken: words)
    drop()
  }

  /// In one step with emptying the place, and with nothing of what is in the field.
  func send(_ words: String, heard: TextBlock.Heard) async -> Bool {
    guard !composer.isLocked else { return false }
    let blocks = [MessageBlock.text(TextBlock(text: words, inputKind: .spoken, heard: heard))]
    // The words are in their place in the store, and come into the field when this is not opened.
    guard await composer.isOpen(for: blocks, pin: model.pin) else { return false }
    askedBefore = model.content.messages.last { $0.role == .owner && $0.beside != true }?.id
    let (id, place, isBeside) = (model.id, place, composer.isBeside)
    let isKept = await withCheckedContinuation { answer in
      composer.afterSaving { workspace in
        do {
          try await workspace.send(
            blocks, in: id, typed: Self.unsent(words), from: place, beside: isBeside)
          answer.resume(returning: true)
        } catch { answer.resume(returning: false) }
      }
    }
    if isKept {
      if isBeside { composer.isBeside = false }
      didSend()
    }
    return isKept
  }

  /// Words that a crash or a lock left in their place. Nobody sends them but the owner. It is the first step in the line,
  /// so what it finds there is not of a turn that begins now.
  private func bringBack() {
    composer.afterSaving { [composer, place] workspace in
      guard let left = try? await workspace.store.composer(place).text.text, !left.isEmpty else {
        return
      }
      await composer.hydrate()
      composer.add(spoken: left)
      composer.afterSaving { try? await $0.store.type(Self.unsent(""), in: place) }
    }
  }

  private static func unsent(_ words: String) -> UnsentText {
    UnsentText(text: words, ranges: [], attachments: [])
  }

  /// Not by the outbox: there it would wait, and stop something else later.
  func stop(_ word: String, heard: TextBlock.Heard) async throws {
    let (id, workspace) = (model.id, model.workspace)
    guard workspace.link.isLive else { throw Problem.noConnection }
    let block: JSONObject = [
      "type": .string("text"), "text": .string(word),
      "inputKind": .string(TextBlock.InputKind.spoken.rawValue), "heard": .string(heard.rawValue),
    ]
    _ = try await workspace.now(
      Mutation(
        kind: .message, route: "POST /threads/\(id)/messages",
        body: ["blocks": .array([.object(block)])], threadId: id))
  }

  func took(setting words: String) -> Bool { takesSetting(words) }
}
