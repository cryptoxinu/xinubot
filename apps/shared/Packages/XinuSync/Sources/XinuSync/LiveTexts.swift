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
  @ObservationIgnored private var received: [Int: String] = [:]
  /// Blocks of which a part is missing here, or holds something that the daemon will take out before it stores them, or
  /// stops where it cannot say so yet. What the last piece says holds for all of the block until there, and whoever
  /// misses a piece never again has the length that it names.
  @ObservationIgnored private var unclean: Set<Int> = []
  /// What may be read aloud before the message is stored, by its place in it: ahead of what is drawn.
  public var clean: [Int: String] { received.filter { !unclean.contains($0.key) } }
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

  func add(_ text: String, block: Int, cleanFrom: Int? = nil) {
    if cleanFrom == received[block, default: ""].utf16.count {
      unclean.remove(block)
    } else {
      unclean.insert(block)
    }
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
  /// The run that came of each message that went from here since the app began. The record of the message does not say.
  public private(set) var runs: [ClientOpId: RunId] = [:]
  /// Grows with every piece that comes in, for whoever reads along.
  public private(set) var steps = 0
  /// How often an answer was taken back, by its talk.
  public private(set) var restarts: [ThreadId: Int] = [:]
  @ObservationIgnored private let frame: Duration

  public init(frame: Duration = .milliseconds(33)) { self.frame = frame }

  func began(_ run: RunId, by message: ClientOpId) { runs[message] = run }

  func add(_ delta: MessageDelta, thread: ThreadId) {
    steps += 1
    if delta.restart == true {
      restarts[thread, default: 0] += 1
      // It was turned down or broke off: its words go at once, and do not flow out first.
      if let live = byThread[thread], live.id == delta.messageId { remove(live) }
      return
    }
    if byThread[thread]?.id != delta.messageId {
      byThread[thread]?.stop()
      byThread[thread] = LiveText(id: delta.messageId, threadId: thread, frame: frame)
    }
    byThread[thread]?.add(
      delta.text, block: delta.blockIndex, cleanFrom: delta.cleanFrom)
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
