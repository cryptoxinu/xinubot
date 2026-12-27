import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

@MainActor protocol MetricApprovalHost: AnyObject, Sendable {
  var link: LinkState { get }
  func read(_ path: String) async throws -> Data
  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer
  func now(_ mutation: Mutation) async throws -> JSONValue
}

extension Workspace: MetricApprovalHost {}

@MainActor @Observable
final class MetricApprovalModel {
  @ObservationIgnored let host: any MetricApprovalHost
  @ObservationIgnored private var reading = 0
  private(set) var drafts: [MetricDraft] = []
  private(set) var isLoading = false
  private(set) var isSaving = false
  private(set) var problem: String?
  private(set) var notice: String?
  static let conflict = "This figure changed on another device. Your decision wasn’t applied."
  static let unconfirmed = "The reply didn’t confirm your decision. Check the figures again."

  init(host: any MetricApprovalHost) { self.host = host }

  func load() async {
    guard !isSaving else { return }
    notice = nil
    await reload()
  }

  private func reload(replacing old: MetricDraft? = nil) async {
    reading += 1
    let request = reading
    isLoading = true
    problem = nil
    defer { if reading == request { isLoading = false } }
    do {
      let latest = try await readDrafts()
      guard request == reading, !Task.isCancelled else { return }
      if let old, latest.contains(where: { $0.id == old.id && $0.rev <= old.rev }) {
        throw Changed()
      }
      drafts = latest
    } catch {
      guard request == reading, !Task.isCancelled else { return }
      drafts = []
      if error is Changed {
        problem = "The figures changed while you were reading. Refresh to review them."
      } else {
        problem = isSaving ? "Couldn’t refresh the figures. Try again." : Words.problem(error)
      }
    }
  }

  func decide(_ decision: MetricDraft.Decision, on draft: MetricDraft) async {
    guard !isSaving, !isLoading, host.link.isLive, drafts.contains(draft),
      let mutation = draft.mutation(decision)
    else { return }
    isSaving = true
    defer { isSaving = false }
    notice = nil
    var replaced: MetricDraft?
    do {
      let answer = try await host.now(mutation)
      let expected: RecordWritten.Change = if case .reject = decision { .removed } else { .changed }
      guard
        let result = try? JSONDecoder().decode(
          RecordWritten.self, from: JSONEncoder().encode(answer)),
        result.id == draft.id, result.rev > draft.rev, result.change == expected
      else {
        throw Changed()
      }
      replaced = draft
      switch decision {
      case .approve: notice = "Figure approved."
      case .change: notice = "Draft saved. Check the figure before approving it."
      case .reject: notice = "Draft rejected."
      }
    } catch DaemonError.refused(let body) where body.details?["reason"] == .string("key_taken") {
      notice = "Another figure already has that metric and period."
    } catch DaemonError.refused(let body) where body.code == .conflict || body.code == .notFound {
      replaced = draft
      notice = Self.conflict
    } catch is Changed {
      notice = Self.unconfirmed
    } catch {
      notice = Words.problem(error)
    }
    // A lost answer may also mean it went through. Never offer the old decision again while rereading.
    drafts.removeAll { $0.id == draft.id }
    await reload(replacing: replaced)
  }

  private struct Changed: Error {}

  private func readDrafts() async throws -> [MetricDraft] {
    let list = try JSONDecoder().decode(TrackersAnswer.self, from: await host.read("/trackers"))
    var result: [MetricDraft] = []
    var seen: Set<RecordId> = []
    for tracker in list.trackers where tracker.slug == "company-metrics" {
      let space = tracker.space
      guard space.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil else {
        throw DaemonError.unreadable
      }
      var after: String?
      repeat {
        try Task.checkCancellation()
        let path =
          "/trackers/\(space)/company-metrics?view=drafts" + (after.map { "&after=\($0)" } ?? "")
        let page = try JSONDecoder().decode(TrackerPage.self, from: await host.read(path))
        guard page.space == space, page.slug == tracker.slug, page.ownerOnly.contains("status"),
          page.key == ["metric", "period"]
        else { throw DaemonError.unreadable }
        for row in page.rows {
          guard row.id.wholeMatch(of: /rec_[0-9A-HJKMNP-TV-Z]{26}/) != nil, row.rev > 0,
            seen.insert(row.id).inserted
          else { throw Changed() }
          // A bot cannot set status. A row with no status is also in the drafts view.
          switch row.data["status"] {
          case nil, .null, .string("draft"): break
          default: continue
          }
          let fields = MetricFields(row.data)
          let previous = try await approval(before: row, in: space, for: fields)
          result.append(
            MetricDraft(space: space, id: row.id, rev: row.rev, fields: fields, previous: previous))
        }
        if let next = page.next, next != page.rows.last?.id { throw Changed() }
        after = page.next
      } while after != nil
    }
    return result
  }

  /// Metric and period form one key. History lists only changed fields, newest first. Walk back a
  /// whole revision at a time so a former value is never paired with today's unit or another period.
  private func approval(before row: TrackerRow, in space: Slug, for draft: MetricFields)
    async throws -> String?
  {
    var data = row.data
    var expected = row.rev
    var after: Int?
    while expected > 1 {
      try Task.checkCancellation()
      let history = try await host.history(of: row.id, after: after)
      guard history.id == row.id, history.space == space, history.tracker == "company-metrics",
        !history.removed, history.rev == row.rev
      else { throw Changed() }
      for revision in history.revisions {
        guard revision.rev == expected else { throw Changed() }
        if revision.gone == true { return "No longer available" }
        for change in revision.changes { data[change.field] = change.before }
        if data["status"] == .string("approved") {
          let prior = MetricFields(data)
          if prior.sameKey(as: draft) {
            guard !prior.value.isEmpty else { return "No longer available" }
            return [prior.value, prior.unit].filter { !$0.isEmpty }.joined(separator: " ")
          }
        }
        expected -= 1
        if expected <= 1 { return nil }
      }
      guard let next = history.next, next == history.revisions.last?.rev else { throw Changed() }
      after = next
    }
    return nil
  }
}
