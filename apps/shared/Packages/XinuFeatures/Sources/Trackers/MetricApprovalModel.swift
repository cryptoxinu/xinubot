import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

@MainActor protocol MetricApprovalHost: AnyObject, Sendable {
  var link: LinkState { get }
  func openProposals() async throws -> [ProposalRecord]
  func suggestion(_ id: ProposalId) async throws -> ProposalRecord?
  func read(_ path: String) async throws -> Data
  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer
  func now(_ mutation: Mutation) async throws -> JSONValue
}

extension Workspace: MetricApprovalHost {}

@MainActor @Observable
final class MetricApprovalModel {
  @ObservationIgnored let host: any MetricApprovalHost
  @ObservationIgnored private let focus: MetricProposal.Focus?
  @ObservationIgnored private var minimumRevision: [RecordId: Int] = [:]
  @ObservationIgnored private var retired: Set<ProposalId> = []
  @ObservationIgnored private var reading = 0
  private(set) var drafts: [MetricDraft] = []
  private(set) var isLoading = false
  private(set) var isSaving = false
  private(set) var problem: String?
  private(set) var notice: String?
  static let conflict = "Your decision wasn’t applied. Check Company figures for changes."
  static let unconfirmed = "The reply didn’t confirm your decision. Check the figures again."

  init(host: any MetricApprovalHost, focus: MetricProposal.Focus? = nil) {
    self.host = host
    self.focus = focus
  }

  /// The talk and its detail share a decision in flight. Never reuse it for a different snapshot.
  static func on(_ stage: Stage, for focus: MetricProposal.Focus) -> MetricApprovalModel? {
    guard let host = stage.host as? any MetricApprovalHost else { return nil }
    let shared = stage.one("figure.\(focus.id)") { MetricApprovalModel(host: host, focus: focus) }
    return shared.focus == focus ? shared : MetricApprovalModel(host: host, focus: focus)
  }

  func load() async {
    guard !isSaving else { return }
    notice = nil
    await reload()
  }

  private func reload() async {
    reading += 1
    let request = reading
    isLoading = true
    problem = nil
    defer { if reading == request { isLoading = false } }
    do {
      let latest = try await readDrafts()
      guard request == reading, !Task.isCancelled else { return }
      // Keep the floor across retries, including an intervening failed or empty read.
      var keys: Set<String> = []
      for draft in latest {
        guard draft.rev >= minimumRevision[draft.id, default: 1],
          !retired.contains(draft.key), keys.insert(draft.key).inserted
        else { throw Changed() }
      }
      for draft in latest { minimumRevision[draft.id] = draft.rev }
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
    do {
      // A legacy row can gain a review without a new revision. Never decide it by direct edit
      // once a proposal is visible. The daemon checks again when applying the write.
      if draft.proposal == nil {
        let offers = try await openFigures()
        guard !offers.contains(where: { $0.record == draft.id }) else { throw ReviewPending() }
        try Task.checkCancellation()
      }
      let answer = try await host.now(mutation)
      let expected: RecordWritten.Change
      if case .reject = decision {
        expected = draft.rejection == .removeDraft ? .removed : .unchanged
      } else {
        expected = .changed
      }
      guard
        let result = try? JSONDecoder().decode(
          RecordWritten.self, from: JSONEncoder().encode(answer)),
        result.id == draft.id, result.change == expected,
        expected == .unchanged ? result.rev == draft.rev : result.rev > draft.rev
      else {
        throw Changed()
      }
      minimumRevision[draft.id] = result.rev
      if let proposal = draft.proposal { retired.insert(proposal) }
      switch decision {
      case .approve: notice = "Figure approved."
      case .change: notice = "Draft saved. Check the figure before approving it."
      case .reject: notice = draft.rejection.notice
      }
    } catch DaemonError.refused(let body) where body.details?["reason"] == .string("key_taken") {
      notice = "Another figure already has that metric and period."
    } catch is ReviewPending {
      notice = Self.conflict
    } catch DaemonError.refused(let body) where body.code == .conflict || body.code == .notFound {
      // Competing mail can leave both cards open at this revision. Only a receipt retires one.
      notice = Self.conflict
    } catch is Changed {
      notice = Self.unconfirmed
    } catch {
      notice = Words.problem(error)
    }
    // A lost answer may also mean it went through. Never offer the old decision again while rereading.
    drafts.removeAll { $0.id == draft.id }
    await reload()
  }

  private struct Changed: Error {}
  private struct ReviewPending: Error {}

  private func openFigures() async throws -> [MetricProposal] {
    let open = try await host.openProposals()
    return try open.filter(\.isCompanyFigure).map(MetricProposal.init)
  }

  private func readDrafts() async throws -> [MetricDraft] {
    let proposals: [MetricProposal]
    let rows: [(Slug, TrackerRow)]
    if let focus {
      guard let record = try await host.suggestion(focus.id) else { return [] }
      let offer = try MetricProposal(record)
      guard focus.matches(offer) else { throw Changed() }
      proposals = [offer]
      rows = try await readRows(in: [offer.space], matching: offer.record)
    } else {
      let list = try JSONDecoder().decode(TrackersAnswer.self, from: await host.read("/trackers"))
      let spaces = list.trackers.filter { $0.slug == "company-metrics" }.map(\.space)
      // Read all pages before the queue so a newly created draft cannot outrun its own card.
      rows = try await readRows(in: spaces)
      proposals = try await openFigures()
    }
    var pending = Dictionary(grouping: proposals, by: \.record)
    var result: [MetricDraft] = []
    for (space, row) in rows {
      let offers = pending.removeValue(forKey: row.id) ?? []
      let approved: Bool
      switch row.data["status"] {
      case nil, .null, .string("draft"): approved = false
      case .string("approved"): approved = true
      default: throw DaemonError.unreadable
      }
      let current = MetricFields(row.data)
      if approved && offers.isEmpty { continue }
      for offer in offers {
        guard offer.space == space, offer.rev == row.rev, offer.fields.sameKey(as: current)
        else { throw Changed() }
      }
      let previous =
        approved ? current.amount : try await approval(before: row, in: space, for: current)
      if offers.isEmpty {
        result.append(
          MetricDraft(space: space, id: row.id, rev: row.rev, fields: current, previous: previous))
      }
      for offer in offers {
        result.append(
          MetricDraft(
            space: space, id: row.id, rev: row.rev, fields: offer.fields,
            previous: previous, proposal: offer.id,
            rejection: .init(
              current: current, offered: offer.fields, owner: row.origin == .owner,
              approved: approved, correction: offer.correction)))
      }
    }
    guard pending.isEmpty else { throw Changed() }
    return result
  }

  private func readRows(in spaces: [Slug], matching record: RecordId? = nil) async throws
    -> [(Slug, TrackerRow)]
  {
    var rows: [(Slug, TrackerRow)] = []
    var seen: Set<RecordId> = []
    for space in spaces {
      guard space.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil else {
        throw DaemonError.unreadable
      }
      var after: String?
      repeat {
        try Task.checkCancellation()
        // An approved row stays approved while a proposed replacement waits beside it.
        let path = "/trackers/\(space)/company-metrics" + (after.map { "?after=\($0)" } ?? "")
        let page = try JSONDecoder().decode(TrackerPage.self, from: await host.read(path))
        guard page.space == space, page.slug == "company-metrics",
          page.ownerOnly.contains("status"), page.ownerOnly.contains("as_of"),
          page.key == ["metric", "period"]
        else { throw DaemonError.unreadable }
        for row in page.rows {
          guard row.id.wholeMatch(of: /rec_[0-9A-HJKMNP-TV-Z]{26}/) != nil,
            row.rev > 0, row.rev < Int.max, seen.insert(row.id).inserted
          else { throw Changed() }
          if record == nil || record == row.id { rows.append((space, row)) }
        }
        if let next = page.next, next != page.rows.last?.id { throw Changed() }
        after = page.next
      } while after != nil && (record == nil || rows.isEmpty)
    }
    return rows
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
            return prior.amount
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
