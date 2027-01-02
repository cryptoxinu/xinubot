#if DEBUG
  import Foundation
  import XinuProtocol

  /// What was changed in the rows of the invented trackers. It takes back the last change, as the daemon does.
  struct FakeRecords {
    private var histories: [RecordId: RecordHistoryAnswer] = [:]

    mutating func keep(_ history: RecordHistoryAnswer) { histories[history.id] = history }

    /// A page of the newest first, with what is older than `after`.
    func page(_ id: RecordId, after: Int?, size: Int = 50) -> RecordHistoryAnswer? {
      guard var history = histories[id] else { return nil }
      let older = history.revisions.filter { $0.rev < after ?? .max }
      history.revisions = Array(older.prefix(size))
      history.next = older.count > size ? history.revisions.last?.rev : nil
      return history
    }

    /// Refuse a stale row, then take back the change offered in its history.
    mutating func undo(_ id: RecordId, rev: Int, by: String, at: Millis) -> RecordWritten? {
      guard var history = histories[id], history.rev == rev, let target = history.canUndo,
        let index = history.revisions.firstIndex(where: { $0.rev == target })
      else { return nil }
      history.revisions[index].undone = true
      let undone = history.revisions[index]
      history.rev += 1
      history.revisions.insert(
        RecordRevision(
          rev: history.rev, at: at, by: by, origin: .owner, change: .undone,
          changes: undone.changes.map {
            RecordChange(
              field: $0.field, before: $0.after, after: $0.before, was: $0.now, now: $0.was)
          }, evidence: [], undone: false, undoes: target), at: 0)
      history.canUndo = history.revisions.first { $0.change != .undone && !$0.undone }?.rev
      let change: RecordWritten.Change =
        switch undone.change {
        case .added: .removed
        case .removed: .added
        default: .changed
        }
      history.removed = change == .removed
      histories[id] = history
      return RecordWritten(id: id, rev: history.rev, change: change)
    }
  }
#endif
