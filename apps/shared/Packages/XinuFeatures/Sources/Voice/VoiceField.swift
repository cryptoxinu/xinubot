import Foundation
import XinuProtocol
import XinuSpeech
import XinuStore
import XinuSync

/// Puts the words of a turn into the field of one talk. From there they go the way of typed ones.
@MainActor
final class VoiceField: TurnSink {
  enum Problem: Error { case noConnection }

  let model: ThreadModel
  /// Whether the words were a setting of this device, which then holds.
  private let takesSetting: (String) -> Bool
  /// Called when a turn went by itself.
  var didSend: () -> Void = {}
  var didBegin: () -> Void = {}

  private(set) var wasEmpty = true
  /// What stands in front of the words of this turn, and how the field looked when they were last put there.
  private var base = ""
  private var wasSpoken = false
  private var shown = ""
  /// Of the words of this turn, those that are part of `base`: the field was changed by hand or by another device while
  /// they came.
  private var settled = ""
  private var held = ""

  init(_ model: ThreadModel, takesSetting: @escaping (String) -> Bool) {
    self.model = model
    self.takesSetting = takesSetting
  }

  private var composer: ComposerState { model.composer }

  var work: TurnWork {
    guard let run = model.content.run, run.isActive else { return .nothing }
    return run.state == .needsOwner && run.needs == .question ? .asking : .atWork
  }

  func begin() {
    didBegin()
    (wasEmpty, wasSpoken) = (!composer.holdsSend && composer.about == nil, composer.isSpoken)
    (base, shown, settled, held) = (composer.text, composer.text, "", "")
  }

  func hold(_ words: String) { write(words) }
  func review(_ words: String) { write(words) }

  private func write(_ words: String) {
    if composer.text != shown { (base, settled) = (composer.text, held) }
    let new = words.hasPrefix(settled) ? String(words.dropFirst(settled.count)) : words
    held = words
    let added = new.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !added.isEmpty else { return }
    let gap = base.isEmpty || base.last?.isWhitespace == true ? "" : " "
    shown = base + gap + added
    composer.dictate(shown)
  }

  func drop() {
    // Whatever else came into the field meanwhile stays.
    if composer.text == shown, shown != base { composer.dictate(base, isSpoken: wasSpoken) }
    (shown, settled, held) = (base, "", "")
  }

  func submit() async {
    if await model.sendMessage() { didSend() }
  }

  /// Not by the outbox: there it would wait, and stop something else later.
  func stop(_ word: String) async throws {
    let (id, workspace) = (model.id, model.workspace)
    guard workspace.link.isLive else { throw Problem.noConnection }
    let block: JSONObject = [
      "type": .string("text"), "text": .string(word),
      "inputKind": .string(TextBlock.InputKind.spoken.rawValue),
    ]
    _ = try await workspace.now(
      Mutation(
        kind: .message, route: "POST /threads/\(id)/messages",
        body: ["blocks": .array([.object(block)])], threadId: id))
  }

  func took(setting words: String) -> Bool { takesSetting(words) }
}
