#if DEBUG
  import Foundation
  import XinuProtocol

  /// Invented trackers with their rows. A change of a row goes as in the daemon: only the revision that it has now is
  /// written over, and whoever is late reads what stands there.
  extension FakeDaemon {
    public func keep(_ tracker: TrackerPage) {
      trackers["\(tracker.space)/\(tracker.slug)"] = tracker
    }

    func trackerList() -> [TrackerListed] {
      trackers.values.sorted { ($0.space, $0.slug) < ($1.space, $1.slug) }.map { page in
        var listed = TrackerListed(
          space: page.space, slug: page.slug, rows: page.rows.count, private: page.private,
          updatedAt: page.rows.map(\.updatedAt).max() ?? 0)
        listed.writers = page.writers
        return listed
      }
    }

    /// Nil: there is none of this name here.
    func tracker(_ path: [String]) -> TrackerPage? {
      path.count == 3 ? trackers["\(path[1])/\(path[2])"] : nil
    }

    /// `path` is `trackers/<space>/<slug>/records`.
    func editTracker(_ path: [String], _ op: RecordEdit) throws -> Data {
      guard case .upsert(let edit) = op, var page = tracker(path.dropLast()) else {
        throw refusal(.notFound)
      }
      guard let place = page.rows.firstIndex(where: { $0.id == edit.recordId }) else {
        throw refusal(.conflict, ["reason": .string("removed")])
      }
      let before = page.rows[place]
      guard before.rev == edit.rev else {
        throw refusal(
          .conflict,
          [
            "reason": .string("changed_since"), "id": .string(before.id),
            "rev": .integer(Int64(before.rev)), "data": .object(before.data),
            "origin": .string(before.origin.rawValue), "removed": .bool(false),
          ])
      }
      page.rows[place].take(edit.values, at: now().millis)
      let row = page.rows[place]
      trackers["\(page.space)/\(page.slug)"] = page
      if var history = records.page(row.id, after: nil, size: .max) {
        history.rev = row.rev
        history.canUndo = row.rev
        history.revisions.insert(
          RecordRevision(
            rev: row.rev, at: row.updatedAt, by: "You, on this device", origin: .owner,
            change: .changed,
            changes: edit.values.keys.sorted().map { field in
              let (was, now) = (before.data[field] ?? .null, row.data[field] ?? .null)
              return RecordChange(
                field: field, before: was, after: now, was: Self.words(was), now: Self.words(now))
            }, evidence: [], undone: false), at: 0)
        records.keep(history)
      }
      tell(row, of: page)
      return try json(RecordWritten(id: row.id, rev: row.rev, change: .changed))
    }

    /// The row goes back too, not only what was written down about it.
    func undoRow(_ written: RecordWritten) {
      guard let last = records.page(written.id, after: nil)?.revisions.first,
        var page = trackers.values.first(where: { $0.rows.contains { $0.id == written.id } }),
        let place = page.rows.firstIndex(where: { $0.id == written.id })
      else { return }
      let values = Dictionary(last.changes.map { ($0.field, $0.after) }) { first, _ in first }
      page.rows[place].take(values, at: now().millis)
      page.rows[place].rev = written.rev
      let row = page.rows[place]
      if written.change == .removed {
        page.rows.remove(at: place)
        page.total -= 1
      }
      trackers["\(page.space)/\(page.slug)"] = page
      tell(row, of: page)
    }

    private func tell(_ row: TrackerRow, of page: TrackerPage) {
      _ = append(
        .recordChanged(
          RecordChanged(
            space: page.space, collection: page.slug, recordId: row.id, rev: row.rev)), in: nil)
    }

    private static func words(_ value: JSONValue) -> String {
      switch value {
      case .null: ""
      case .string(let text): text
      default: (try? JSONEncoder().encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
      }
    }
  }

  extension TrackerRow {
    fileprivate mutating func take(_ values: JSONObject, at: Millis) {
      for (field, value) in values {
        data[field] = value == .null ? nil : value
        shown[field] = nil
      }
      rev += 1
      updatedAt = at
    }
  }
#endif
