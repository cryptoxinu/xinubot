import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Somebody else was faster: both values of the field, side by side, until the owner says which one holds.
struct TrackerConflict: Equatable, Sendable {
  struct Also: Equatable, Sendable, Identifiable {
    let field: TrackerField
    let was: JSONValue?
    let now: JSONValue?
    var id: String { field.name }
  }

  /// The row as it was shown with the question. An answer counts for this revision and no newer one.
  let row: TrackerRow
  let field: TrackerField
  let yours: JSONValue
  /// Nil: the field is empty by now.
  let now: JSONValue?
  /// What else is another one than the owner saw when they began.
  let also: [Also]
}

/// One tracker. It lives as long as the app is open with this Mac, so that its rows are there without a connection.
/// Nothing of it is written to the disk of this device.
@MainActor @Observable
final class TrackerModel {
  enum Saved: Equatable { case saved, conflict, failed }

  let space: Slug
  let slug: Slug
  var choice = TrackerChoice()
  private(set) var isReading = false
  private(set) var isSaving = false
  /// Why the last reading did not work.
  private(set) var problem: String?
  /// Why the last change was not made.
  private(set) var refusal: String?
  @ObservationIgnored let host: any TrackerHost
  @ObservationIgnored private let clock: () -> Date
  @ObservationIgnored private var request = 0
  private var held: Held?
  private var met: (conflict: TrackerConflict, purges: Int)?

  private struct Held {
    var copy: TrackerCopy
    let purges: Int
  }

  /// More pages than these are not read for one table. The page says how many rows are left.
  static let mostPages = 50

  init(
    space: Slug, slug: Slug, host: any TrackerHost, clock: @escaping () -> Date = { Date() }
  ) {
    (self.space, self.slug, self.host, self.clock) = (space, slug, host, clock)
  }

  /// The one of this tracker, or nil for a name that is none and before a Mac is paired.
  static func on(_ stage: Stage, space: Slug, slug: Slug) -> TrackerModel? {
    guard let host = stage.host as? any TrackerHost, isSlug(space), isSlug(slug) else { return nil }
    return stage.lasting("tracker.\(space)/\(slug)") {
      TrackerModel(space: space, slug: slug, host: host)
    }
  }

  nonisolated static func isSlug(_ text: String) -> Bool {
    text.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil
  }
  nonisolated static func isRecord(_ text: String) -> Bool {
    text.wholeMatch(of: /rec_[0-9A-HJKMNP-TV-Z]{26}/) != nil
  }

  /// What was read before something was deleted for good is not shown again: it may hold just that.
  var copy: TrackerCopy? {
    guard let held, held.purges == host.trackerPurges else { return nil }
    return held.copy
  }

  var conflict: TrackerConflict? { met?.purges == host.trackerPurges ? met?.conflict : nil }

  /// The figures of the company are decided on their own card, and an approved one is never changed in place.
  var isFigures: Bool { slug == "company-metrics" }

  /// Why this value cannot be changed now. Nil: it can.
  func whyNot(_ field: TrackerField) -> String? {
    if !host.link.isLive { return TrackerWords.offline }
    switch field.type {
    case .unknown: return String(localized: "Update the app to change this.")
    case .person where copy?.people.isEmpty != false:
      return String(localized: "Your Mac did not say who can be chosen here.")
    default: return nil
    }
  }

  // MARK: Reading

  func load() async {
    guard host.link.isLive, !isSaving else { return }
    request += 1
    let (own, purges) = (request, host.trackerPurges)
    isReading = true
    defer { if own == request { isReading = false } }
    do {
      let fresh = try await fresh()
      // A change of the owner, a newer reading or a purge came in between: this one knows nothing of it.
      guard own == request, purges == host.trackerPurges, !Task.isCancelled else { return }
      held = Held(copy: fresh, purges: purges)
      problem = nil
      if let view = choice.view, fresh.views[view] == nil { choice.view = nil }
    } catch is CancellationError {} catch {
      guard own == request, !Task.isCancelled else { return }
      problem = Words.problem(error)
    }
  }

  private func fresh() async throws -> TrackerCopy {
    let all = try await pages(view: nil)
    var views: [String: TrackerCopy.Seen] = [:]
    // Read now, as nobody can be asked for them later without a connection.
    for view in all.views where view.wholeMatch(of: /[a-z][a-z0-9_]{0,39}/) != nil {
      let page = try await pages(view: view)
      views[view] = TrackerCopy.Seen(columns: page.columns, ids: page.rows.map(\.id))
    }
    let hasPeople = all.fields.contains { $0.type == .person }
    return TrackerCopy(
      all, views: views, people: hasPeople ? await people() : [:], readAt: clock())
  }

  /// The rows moved between two pages, so what was put together is not one state of the tracker.
  private struct Moved: Error {}

  private func pages(view: String?) async throws -> TrackerPage {
    do { return try await onePass(view) } catch is Moved {
      do { return try await onePass(view) } catch is Moved { throw DaemonError.unreadable }
    }
  }

  private func onePass(_ view: String?) async throws -> TrackerPage {
    var whole: TrackerPage?
    var seen: Set<RecordId> = []
    var after: String?
    for _ in 0..<Self.mostPages {
      try Task.checkCancellation()
      let asked = [view.map { "view=\($0)" }, after.map { "after=\($0)" }].compactMap(\.self)
      let path =
        "/trackers/\(space)/\(slug)" + (asked.isEmpty ? "" : "?" + asked.joined(separator: "&"))
      let page: TrackerPage
      do {
        page = try JSONDecoder().decode(TrackerPage.self, from: await host.read(path))
      } catch DaemonError.refused(let body) where body.code == .invalidArgument && after != nil {
        // The last row of the page before is not in this list any more.
        throw Moved()
      }
      guard page.space == space, page.slug == slug else { throw DaemonError.unreadable }
      for row in page.rows {
        guard Self.isRecord(row.id), row.rev > 0 else { throw DaemonError.unreadable }
        guard seen.insert(row.id).inserted else { throw Moved() }
      }
      if whole == nil { whole = page } else { whole?.rows += page.rows }
      after = page.next
      guard let after else { break }
      guard after == page.rows.last?.id else { throw DaemonError.unreadable }
    }
    guard let whole else { throw DaemonError.unreadable }
    return whole
  }

  private struct People: Decodable {
    struct Person: Decodable {
      let entityId: String
      let name: String
    }
    let people: [Person]
  }

  /// Names for the people of the rows. A table without them is still the table, so a failure costs only the names.
  private func people() async -> [String: String] {
    guard let data = try? await host.read("/entities?space=\(space)"),
      let answer = try? JSONDecoder().decode(People.self, from: data)
    else { return [:] }
    return Dictionary(answer.people.map { ($0.entityId, $0.name) }) { first, _ in first }
  }

  // MARK: Changing

  /// `row` is the row as the owner saw it when they began: its revision goes along, so that a change by somebody else in
  /// the meantime is not written over.
  @discardableResult
  func save(_ value: JSONValue, in field: TrackerField, of row: TrackerRow) async -> Saved {
    guard !isSaving, !isFigures, whyNot(field) == nil else { return .failed }
    isSaving = true
    // A reading that is on its way does not know of this change.
    request += 1
    isReading = false
    refusal = nil
    met = nil
    let result = await send(value, field, row)
    isSaving = false
    // Also after a refusal and a lost answer: only the Mac knows how the row is now.
    await load()
    return result
  }

  private func send(_ value: JSONValue, _ field: TrackerField, _ row: TrackerRow) async -> Saved {
    let op: JSONObject = [
      "type": .string("upsert"), "recordId": .string(row.id), "rev": .integer(Int64(row.rev)),
      "values": .object([field.name: value]),
    ]
    let mutation = Mutation(
      kind: .other, route: "POST /trackers/\(space)/\(slug)/records", body: ["op": .object(op)])
    do {
      let written = try await host.now(mutation).read(RecordWritten.self)
      guard written.id == row.id, written.rev >= row.rev else { throw DaemonError.unreadable }
      var data = row.data
      data[field.name] = value == .null ? nil : value
      held?.copy.put(data, rev: written.rev, in: row.id)
      return .saved
    } catch DaemonError.refused(let body) where body.code == .conflict {
      return meet(body.details ?? [:], value, field, row)
    } catch {
      refusal = Words.problem(error)
      return .failed
    }
  }

  private func meet(
    _ details: JSONObject, _ value: JSONValue, _ field: TrackerField, _ row: TrackerRow
  ) -> Saved {
    let reason = details["reason"]
    if reason == .string("removed") || details["removed"] == .bool(true) {
      held?.copy.remove(row.id)
      refusal = TrackerWords.gone
      return .failed
    }
    if reason == .string("key_taken") {
      refusal = TrackerWords.taken
      return .failed
    }
    guard case .object(let data)? = details["data"], case .integer(let newer)? = details["rev"],
      details["id"] == .string(row.id), let rev = Int(exactly: newer), rev > row.rev
    else {
      refusal = TrackerWords.review
      return .failed
    }
    held?.copy.put(data, rev: rev, in: row.id)
    func kept(_ name: String, _ data: JSONObject) -> JSONValue? {
      data[name].flatMap { $0 == .null ? nil : $0 }
    }
    let now = kept(field.name, data)
    // The answer to an earlier try was lost, or both wanted the same.
    if now == (value == .null ? nil : value) { return .saved }
    let also = (held?.copy.head.fields ?? []).compactMap { other -> TrackerConflict.Also? in
      let (was, now) = (kept(other.name, row.data), kept(other.name, data))
      return other.name == field.name || was == now
        ? nil : TrackerConflict.Also(field: other, was: was, now: now)
    }
    var newest = row
    (newest.data, newest.rev, newest.shown) = (data, rev, [:])
    met = (
      TrackerConflict(row: newest, field: field, yours: value, now: now, also: also),
      host.trackerPurges
    )
    return .conflict
  }

  /// The owner has seen both. Theirs is sent once more with the revision that they were shown, so a still newer change
  /// is asked about again.
  func takeMine() async -> Saved {
    guard let met, let conflict else { return .failed }
    let result = await save(conflict.yours, in: conflict.field, of: conflict.row)
    // It did not get there, so the question stands as before and the value of the owner is not lost.
    if result == .failed, copy?.row(conflict.row.id) != nil { self.met = met }
    return result
  }

  func keepTheirs() { (met, refusal) = (nil, nil) }
  func clearRefusal() { refusal = nil }
}
