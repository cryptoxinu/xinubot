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
  @ObservationIgnored private var pending: [Character] = []
  @ObservationIgnored private var pacing: Task<Void, Never>?
  @ObservationIgnored private let frame: Duration

  init(id: MessageId, threadId: ThreadId, frame: Duration) {
    self.id = id
    self.threadId = threadId
    self.frame = frame
  }

  func add(_ text: String, block: Int) {
    if received[block] == nil, !received.isEmpty { pending += Array("\n\n") }
    received[block, default: ""] += text
    pending += Array(text)
    guard pacing == nil else { return }
    pacing = Task { [weak self] in
      while !Task.isCancelled, let self, self.step() { try? await Task.sleep(for: self.frame) }
      self?.pacing = nil
    }
  }

  /// Text arrives in lumps. Showing a share of what waits at each frame makes it flow, and a long backlog runs faster.
  private func step() -> Bool {
    guard !pending.isEmpty else { return false }
    let count = min(pending.count, max(2, pending.count / 6))
    shown += String(pending.prefix(count))
    pending.removeFirst(count)
    return true
  }

  func stop() { pacing?.cancel() }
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
    live.stop()
    byThread[thread] = nil
  }

  func endAll() {
    byThread.values.forEach { $0.stop() }
    byThread = [:]
  }
}
