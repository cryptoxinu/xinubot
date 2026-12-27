import CoreGraphics
import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

@MainActor @Suite struct MetricApprovalTests {
  /// Synthetic screenshots in the Mac and iPhone test results, without opening a real workspace.
  @Test(arguments: [false, true]) func approvalCardPictures(largeText: Bool) async throws {
    let host = FigureHost()
    host.revise(["status": .string("approved")])
    host.revise([
      "value": .number(4.125), "status": .string("draft"),
      "source": .string("September ledger · Revised subscription totals from the quarterly report"),
    ])
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    let phone = Size.target == Size.touch
    let width: CGFloat = phone ? 393 : 560
    for scheme in [ColorScheme.light, .dark] {
      let card = MetricApprovalCard(draft: draft) { _ in Issue.record("Rendering sent an edit") }
        .padding(Space.l).frame(width: width).fixedSize(horizontal: false, vertical: true)
        .background(Tint.canvas).environment(\.colorScheme, scheme)
        .dynamicTypeSize(largeText ? .accessibility5 : .large)
      let renderer = ImageRenderer(content: card)
      renderer.scale = 1
      let image = try #require(renderer.cgImage)
      #expect(image.width == Int(width))
      let name = "metric-approval-\(phone ? "phone" : "mac")-\(largeText ? "largest" : "usual")"
      Testing.Attachment.record(
        image, named: "\(name)-\(scheme == .dark ? "dark" : "light").png", as: .png)
    }
  }

  @Test func theCardShowsTheLastApprovalAcrossPagesOfPartialChanges() async throws {
    #expect(Catalog(registrations).hasSurface(MetricApprovalSurface.id))
    let host = FigureHost()
    host.revise(["status": .string("approved")])
    host.revise(["status": .string("draft"), "unit": .string("USD"), "period": .string("2026 q3")])
    host.revise(["value": .number(4.125)])
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    #expect(draft.rev == 4)
    #expect(draft.fields.metric == "Recurring revenue")
    #expect(draft.fields.period == "2026 q3")
    #expect(draft.fields.value == "4.125")
    #expect(draft.fields.unit == "USD")
    #expect(draft.fields.asOf == "2026-09-30")
    #expect(draft.fields.source == "September ledger")
    #expect(draft.previous == "3.9 million USD")
    #expect(host.cursors == [nil, 4])
  }

  @Test func aDifferentPeriodNeverSuppliesTheComparison() async throws {
    let host = FigureHost()
    host.revise(["status": .string("approved")])
    host.revise(["status": .string("draft"), "period": .string("2026 Q4")])
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    #expect(draft.previous == nil)
  }

  @Test func oneDeviceChangesTheDraftAndTheOtherMustReadItBeforeApproving() async throws {
    let host = FigureHost()
    let phone = MetricApprovalModel(host: host)
    let mac = MetricApprovalModel(host: host)
    await phone.load()
    await mac.load()
    let old = try #require(phone.drafts.first)
    let displayed = try #require(mac.drafts.first)
    var correction = displayed.fields
    correction.value = "4.125"
    await mac.decide(.change(correction), on: displayed)
    #expect(host.sent.first?.route == "POST /trackers/work/company-metrics/records")
    #expect(
      host.ops == [
        .upsert(RecordUpsert(recordId: old.id, rev: 1, values: ["value": .number(4.125)]))
      ])
    #expect(mac.drafts.first?.rev == 2)
    await phone.decide(.approve, on: old)
    #expect(
      host.ops.last
        == .upsert(RecordUpsert(recordId: old.id, rev: 1, values: ["status": .string("approved")])))
    #expect(phone.notice == MetricApprovalModel.conflict)
    let fresh = try #require(phone.drafts.first)
    #expect(fresh.rev == 2)
    #expect(fresh.fields.value == "4.125")
    await phone.decide(.reject, on: old)
    #expect(host.sent.count == 2)
    await phone.decide(.approve, on: fresh)
    #expect(
      host.ops.last
        == .upsert(RecordUpsert(recordId: old.id, rev: 2, values: ["status": .string("approved")])))
    #expect(phone.drafts.isEmpty)
    await mac.decide(.reject, on: fresh)
    #expect(mac.notice == MetricApprovalModel.conflict)
    #expect(mac.drafts.isEmpty)
    #expect(host.ops.count == 4)
  }

  @Test func rejectionRemovesOnlyTheDisplayedRevision() async throws {
    let host = FigureHost()
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    await model.decide(.reject, on: draft)
    #expect(host.ops == [.remove(RecordRemove(recordId: draft.id, rev: draft.rev))])
    #expect(model.drafts.isEmpty)
  }

  @Test(arguments: [true, false]) func aLateReadCannotReplaceANewerResult(fails: Bool) async {
    let host = FigureHost()
    let model = MetricApprovalModel(host: host)
    host.beforeReturningPage = {
      host.revise(["value": .integer(0)])
      await model.load()
      if fails { throw DaemonError.down }
    }
    await model.load()
    #expect(model.drafts.first?.fields.value == "0")
    #expect(model.drafts.first?.rev == 2)
    #expect(model.problem == nil)
  }

  @Test func newerEvidenceDuringHistoryReadLeavesNoActionableCard() async {
    let host = FigureHost()
    host.revise(["value": .integer(7)])
    host.beforeReturningPage = { host.revise(["source": .string("Later ledger")]) }
    let model = MetricApprovalModel(host: host)
    await model.load()
    #expect(model.drafts.isEmpty)
    #expect(model.problem != nil)
  }

  @Test func aStalePageAfterApprovalCannotBringBackTheOldButtons() async throws {
    let host = FigureHost()
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    host.staleRow = host.row
    await model.decide(.approve, on: draft)
    #expect(model.drafts.isEmpty)
    #expect(model.problem != nil)
    await model.decide(.reject, on: draft)
    #expect(host.sent.count == 1)
  }

  @Test func anOldWriteReceiptNeverConfirmsAnApproval() async throws {
    let host = FigureHost()
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    host.receipt = .object([
      "id": .string(draft.id), "rev": .integer(1), "change": .string("changed"),
    ])
    await model.decide(.approve, on: draft)
    #expect(model.notice == MetricApprovalModel.unconfirmed)
    #expect(host.sent.count == 1)
    #expect(model.drafts.isEmpty)
  }

  @Test func noApprovalWithoutADateAndNoSilentRounding() async throws {
    let host = FigureHost()
    host.row.data["as_of"] = nil
    host.row.data["status"] = nil
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    await model.decide(.approve, on: draft)
    var edited = draft.fields
    edited.asOf = "2026-02-30"
    await model.decide(.change(edited), on: draft)
    edited.asOf = "2026-09-30"
    for invalid in ["NaN", "1,200", "3.900000000000000001", "9007199254740993"] {
      edited.value = invalid
      await model.decide(.change(edited), on: draft)
    }
    #expect(host.sent.isEmpty)
    edited.value = draft.fields.value
    await model.decide(.change(edited), on: draft)
    #expect(
      host.ops == [
        .upsert(RecordUpsert(recordId: draft.id, rev: 1, values: ["as_of": .string("2026-09-30")]))
      ])
    #expect(model.drafts.first?.rev == 2)
  }
}

/// Two clients share one invented row. History returns one sparse revision per page.
@MainActor private final class FigureHost: MetricApprovalHost {
  let link = LinkState.live
  var row = TrackerRow(
    id: "rec_01JZ0000000000000000000001", rev: 1,
    data: [
      "metric": .string("Recurring revenue"), "period": .string("2026 Q3"),
      "value": .number(3.9), "unit": .string("million USD"), "as_of": .string("2026-09-30"),
      "source": .string("September ledger"), "status": .string("draft"),
    ], shown: [:], origin: .imported, updatedAt: 1)
  var sent: [Mutation] = []
  var ops: [RecordEdit] = []
  var cursors: [Int?] = []
  var beforeReturningPage: (@MainActor () async throws -> Void)?
  var staleRow: TrackerRow?
  var receipt: JSONValue?
  private var removed = false
  private var history: [RecordRevision] = []

  func read(_ path: String) async throws -> Data {
    if path == "/trackers" {
      let listed = TrackerListed(
        space: "work", slug: "company-metrics", rows: 1, private: false, updatedAt: 1)
      return try JSONEncoder().encode(TrackersAnswer(trackers: removed ? [] : [listed]))
    }
    #expect(path == "/trackers/work/company-metrics?view=drafts")
    let current = staleRow ?? row
    let rows = current.data["status"] == .string("approved") ? [] : [current]
    let page = TrackerPage(
      space: "work", slug: "company-metrics", fields: [], key: ["metric", "period"],
      protected: ["value", "unit"], ownerOnly: ["status", "as_of"], writers: [], private: false,
      views: ["drafts"], columns: [], rows: rows, total: rows.count)
    let pending = beforeReturningPage
    beforeReturningPage = nil
    try await pending?()
    return try JSONEncoder().encode(page)
  }

  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer {
    cursors.append(after)
    let revisions = history.filter { $0.rev < (after ?? .max) }
    return RecordHistoryAnswer(
      id: record, space: "work", tracker: "company-metrics", title: "", rev: row.rev,
      removed: removed, revisions: Array(revisions.prefix(1)),
      next: revisions.count > 1 ? revisions.first?.rev : nil)
  }

  func revise(_ values: JSONObject) {
    let changes = values.map { field, value in
      RecordChange(field: field, before: row.data[field] ?? .null, after: value, was: "", now: "")
    }
    row.rev += 1
    row.data.merge(values) { _, new in new }
    history.insert(
      RecordRevision(
        rev: row.rev, at: 1, by: "You", origin: .owner, change: .changed,
        changes: changes, evidence: [], undone: false), at: 0)
  }

  func now(_ mutation: Mutation) async throws -> JSONValue {
    sent.append(mutation)
    let op = try JSONDecoder().decode(
      RecordEdit.self, from: JSONEncoder().encode(mutation.body["op"]))
    ops.append(op)
    let change: RecordWritten.Change
    switch op {
    case .upsert(let edit) where edit.rev == row.rev && edit.recordId == row.id:
      revise(edit.values)
      change = .changed
    case .remove(let edit) where edit.rev == row.rev && edit.recordId == row.id:
      removed = true
      row.rev += 1
      change = .removed
    default:
      throw DaemonError.refused(ErrorBody(code: .conflict, message: "", retryable: false))
    }
    return receipt
      ?? .object([
        "id": .string(row.id), "rev": .integer(Int64(row.rev)), "change": .string(change.rawValue),
      ])
  }
}
