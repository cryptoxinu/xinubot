import XinuProtocol
import XinuStore

/// Work that went on after its first part: one row for all of it, however long it takes (R-338).
struct LongWork: Equatable {
  enum State { case works, waits, over }

  let run: RunId
  /// One line for each part that is over, oldest first. Never empty.
  let parts: [RunLeg]
  /// When the last line was written.
  let toldAt: Millis
  let state: State
  /// A card asks what shall become of it, and one of its buttons ends it.
  var isAsked = false

  /// The one that is under way, or the last one.
  var part: Int { (parts.last?.leg ?? 0) + (state == .works ? 1 : 0) }
  var startedAt: Millis { parts.last?.startedAt ?? toldAt }

  /// Those that begin among the messages that are shown. Of an older one the row comes with its message.
  static func all(in content: ThreadContent) -> [LongWork] {
    var order: [RunId] = []
    var parts: [RunId: [RunLeg]] = [:]
    var toldAt: [RunId: Millis] = [:]
    for event in content.legs {
      guard case .runLeg(let leg) = event.payload else { continue }
      if parts[leg.runId] == nil { order.append(leg.runId) }
      parts[leg.runId, default: []].append(leg)
      toldAt[leg.runId] = event.at
    }
    let oldest = content.more ? content.messages.first?.createdAt : nil
    return order.compactMap { run in
      guard let lines = parts[run], let at = toldAt[run] else { return nil }
      var work = LongWork(run: run, parts: lines, toldAt: at, state: state(of: run, content.run))
      work.isAsked = work.state == .waits && content.cards.contains { asks($0, about: run) }
      // What is under way is never out of sight.
      return work.state != .over || oldest.map({ $0 <= work.startedAt }) ?? true ? work : nil
    }
  }

  private static func asks(_ card: CardRecord, about run: RunId) -> Bool {
    guard card.runId == run, card.state == .open, case .notice(let notice) = card.body else {
      return false
    }
    return notice.actions.contains(.stopHere)
  }

  private static func state(of id: RunId, _ run: RunStatus?) -> State {
    guard let run, run.id == id, run.isActive else { return .over }
    return run.state == .needsOwner && run.needs == .limit ? .waits : .works
  }
}
