import Foundation
import Observation
import XinuProtocol

/// A bot's words while it writes them. Only the view of this one message watches it, so a long answer redraws nothing
/// else.
@MainActor @Observable
public final class LiveText: Identifiable {
  public let id: MessageId
  public let threadId: ThreadId
  /// What is drawn. It follows `received` in even steps.
  public private(set) var shown = ""
  /// The block that its first word belongs to. The ones before it are in the store, and stand above these words.
  public private(set) var from = 0
  @ObservationIgnored private var received: [Int: String] = [:]
  @ObservationIgnored private var pending: [Character] = []
  @ObservationIgnored private var pacing: Task<Void, Never>?
  @ObservationIgnored private let frame: Duration
  /// Set once the complete message is in the store: called when the last letter is on screen.
  @ObservationIgnored private var whenShown: (() -> Void)?

  init(id: MessageId, threadId: ThreadId, frame: Duration) {
    self.id = id
    self.threadId = threadId
    self.frame = frame
  }

  func add(_ text: String, block: Int) {
    if received.isEmpty { from = block }
    // The block before this one is complete and the message is not, so nothing ends when its letters are shown.
    whenShown = nil
    if received[block] == nil, !received.isEmpty { pending += Array("\n\n") }
    received[block, default: ""] += text
    pending += Array(text)
    guard pacing == nil else { return }
    pacing = Task { [weak self] in
      while !Task.isCancelled, let self, self.step() { try? await Task.sleep(for: self.frame) }
      self?.pacing = nil
      self?.whenShown?()
    }
  }

  var isFinishing: Bool { whenShown != nil }

  /// The words that are still to come flow out first, so the end of an answer does not jump.
  func finish(_ done: @escaping () -> Void) {
    if pending.isEmpty { done() } else { whenShown = done }
  }

  /// The words of the whole message as far as they are known: of its blocks in the store, those that came before.
  public func whole(after stored: [MessageBlock]) -> String {
    let before = stored.prefix(from).compactMap { block -> String? in
      if case .text(let block) = block, !block.text.isEmpty { block.text } else { nil }
    }
    return (before + [shown]).joined(separator: "\n\n")
  }

  /// Text arrives in lumps. Showing a share of what waits at each frame makes it flow, and a long backlog runs faster.
  private func step() -> Bool {
    guard !pending.isEmpty else { return false }
    let count = min(pending.count, max(2, pending.count / 6))
    shown += String(pending.prefix(count))
    pending.removeFirst(count)
    return true
  }

  func stop() {
    whenShown = nil
    pacing?.cancel()
  }
}

@MainActor @Observable
public final class LiveTexts {
  public private(set) var byThread: [ThreadId: LiveText] = [:]
  @ObservationIgnored private let frame: Duration

  public init(frame: Duration = .milliseconds(33)) { self.frame = frame }

  func add(_ delta: MessageDelta, thread: ThreadId) {
    if byThread[thread]?.id != delta.messageId {
      byThread[thread]?.stop()
      byThread[thread] = LiveText(id: delta.messageId, threadId: thread, frame: frame)
    }
    byThread[thread]?.add(delta.text, block: delta.blockIndex)
  }

  /// The complete message is in the store, or its run has ended.
  func end(_ thread: ThreadId, message: MessageId? = nil) {
    guard let live = byThread[thread], message == nil || live.id == message else { return }
    // The run ended. Words whose message is in the store already may still flow out.
    guard message != nil else { return live.isFinishing ? () : remove(live) }
    live.finish { [weak self] in self?.remove(live) }
  }

  private func remove(_ live: LiveText) {
    live.stop()
    if byThread[live.threadId] === live { byThread[live.threadId] = nil }
  }

  func endAll() {
    for live in byThread.values { live.stop() }
    byThread = [:]
  }
}
