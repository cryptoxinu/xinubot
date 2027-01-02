import CoreGraphics
import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

@MainActor @Suite struct MetricApprovalTests {
  /// Synthetic screenshots in the Mac and iPhone test results, without opening a real workspace.
  @Test(arguments: [false, true]) func approvalCardPictures(largeText: Bool) async throws {
    let (demo, workspace) = try await open(.scene("figures"))
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let cards = await demo.daemon.cards
    let proposal = try #require(cards.first)
    let body = try ProposalModule.model(proposal)
    let model = try #require(MetricApprovalModel.on(stage, for: .card(body)))
    defer { withExtendedLifetime(model) {} }
    await model.load()
    #expect(model.drafts.first?.previous == "3.9 million USD")
    let phone = Size.target == Size.touch
    let width: CGFloat = phone ? 393 : 560
    for scheme in [ColorScheme.light, .dark] {
      let card = CardFrame(card: proposal, status: CardStatus(), bot: .app, stage: stage)
        .padding(Space.l).frame(width: width).fixedSize(horizontal: false, vertical: true)
        .background(Tint.canvas).environment(\.colorScheme, scheme)
        .dynamicTypeSize(largeText ? .accessibility5 : .large)
      let renderer = ImageRenderer(content: card)
      renderer.scale = 1
      let image = try #require(renderer.cgImage)
      #expect(image.width == Int(width))
      #expect(
        image.height > 300, "The proposal must show the facts and actions."
      )
      if !largeText {
        #expect(image.height < 700, "A refresh must not reserve loading rows above the figure.")
      }
      let name = "metric-approval-\(phone ? "phone" : "mac")-\(largeText ? "largest" : "usual")"
      Testing.Attachment.record(
        image, named: "\(name)-\(scheme == .dark ? "dark" : "light").png", as: .png)
    }
  }

  @Test func onlyAnInvalidDateNeedsFormatHelpOnReview() {
    var fields = MetricFields(FigureHost().row.data)
    #expect(fields.reviewNote == nil)
    for missing in ["", "  "] {
      fields.asOf = missing
      #expect(fields.reviewNote == "Add a date before you approve this figure.")
      #expect(fields.problem != nil)
    }
    fields.asOf = "2026-02-30"
    #expect(fields.reviewNote?.contains("year-month-day") == true)
    fields.asOf = "2026-02-28"
    #expect(fields.reviewNote == nil)
    fields.unit = ""
    #expect(fields.reviewNote == "Add the metric, period, unit and source before approval.")
  }

  @Test func approvalIsTheNextStepOnlyOnceTheFigureIsWhole() {
    var fields = MetricFields(FigureHost().row.data)
    #expect(fields.nextStep == .approve)
    for missing in ["", "  "] {
      fields.asOf = missing
      #expect(fields.nextStep == .addDate)
    }
    fields.asOf = "2026-02-30"
    #expect(!fields.hasValidDate)
    #expect(fields.nextStep == .change)
    fields.asOf = "2026-02-28"
    #expect(fields.hasValidDate)
    #expect(fields.nextStep == .approve)
    fields.unit = ""
    #expect(fields.nextStep == .change)
  }

  @Test func onlyABareReferenceIsCalledOne() {
    var fields = MetricFields(FigureHost().row.data)
    for reference in ["mail_october_02", "18f3a2b9c01", "mail_\u{200B}02"] {
      fields.source = reference
      #expect(fields.hasSourceReference)
    }
    for words in ["September ledger", "October 2 mail", "Books", ""] {
      fields.source = words
      #expect(!fields.hasSourceReference)
    }
  }

  #if os(macOS)
    private func heard(_ change: (inout MetricFields) -> Void) -> [String] {
      var fields = MetricFields(FigureHost().row.data)
      change(&fields)
      let draft = MetricDraft(
        space: "work", id: "rec_01JZ0000000000000000000001", rev: 1, fields: fields,
        previous: "3.9 million USD")
      return Heard(MetricApprovalCard(draft: draft, history: {}, decide: { _ in })).words
    }

    @Test func aMissingDateIsWarnedOfInItsRowAndLeavesNoApproveButton() throws {
      let words = heard {
        $0.asOf = ""
        $0.source = "mail_october_02"
      }
      let warning = try #require(words.firstIndex { $0.contains("Date missing") })
      let add = try #require(words.firstIndex { $0.contains("Add date") })
      #expect(warning < add)
      #expect(words.contains { $0.contains("Change") })
      #expect(words.contains { $0.contains("Reject") })
      #expect(!words.contains { $0.contains("Approve") })
      let all = words.joined(separator: "\n")
      #expect(all.contains("Source reference") && all.contains("mail_october_02"))
      #expect(all.contains("Only this reference is available here."))
    }

    @Test func aDateThatCannotBeReadIsShownWithoutAnApproveButton() {
      let words = heard { $0.asOf = "2026-02-30" }
      #expect(words.contains { $0.contains("Date not valid: 2026-02-30") })
      #expect(words.contains { $0.contains("Change") })
      #expect(!words.contains { $0.contains("Approve") || $0.contains("Add date") })
    }

    @Test func aWholeFigureOffersApprovalAndNoWarning() {
      let words = heard { _ in }
      // The title asks the question. The button is another element.
      #expect(words.contains { $0.contains("Approve") && !$0.contains("this figure?") })
      #expect(words.contains { $0.contains("September ledger") })
      #expect(
        !words.contains {
          $0.contains("Date missing") || $0.contains("Add date") || $0.contains("reference")
        })
    }
  #endif

  @Test func theSourceKeepsItsLastDigitsTogetherAtLargeText() throws {
    var fields = MetricFields(FigureHost().row.data)
    fields.source = "mail_october_02"
    let source = fields.reviewSource
    #expect(source.label == "mail_october_02")
    let shown = String(source.text.characters)
    #expect(shown.replacingOccurrences(of: "\u{200B}", with: "") == fields.source)
    let starts = AddedHyphens.starts(
      of: Text(source.text).exactly().font(Letters.act), width: Size.target == Size.touch ? 329 : 80
    )
    #expect(starts.count > 1)
    let last = try #require(starts.last)
    #expect(shown.dropFirst(last).hasSuffix("02"))

    fields.source = "mail_\u{200B}02"
    let marked = fields.reviewSource
    #expect(marked.label == "mail_[zero-width space]02")
    #expect(String(marked.text.characters) == marked.label)
  }

  @Test func aMailCorrectionIsAnOfferBesideTheApprovalAndRejectKeepsTheRow() async throws {
    let (demo, workspace) = try await open(.scene("figures"))
    let cards = await demo.daemon.cards
    let card = try #require(cards.first)
    let catalog = Catalog(registrations)
    let body = try ProposalModule.model(card)
    #expect(body.metricRev == 1)
    #expect(catalog.actions(card, CardStatus()).isEmpty)
    let suggestions = Suggestions(workspace: workspace)
    await suggestions.load()
    let proposal = try #require(suggestions.match(card))
    #expect(suggestions.record(of: card) == nil)
    #expect(suggestions.alone(beside: [card]).isEmpty)
    let inline = MetricApprovalModel(host: workspace, focus: .card(body))
    let list = MetricApprovalModel(host: workspace)
    let suggestion = MetricApprovalModel(host: workspace, focus: .suggestion(proposal))
    for model in [inline, list, suggestion] { await model.load() }
    let correction = try #require(inline.drafts.first)
    #expect(list.drafts == [correction])
    #expect(suggestion.drafts == [correction])
    #expect(correction.proposal == body.proposalId)
    #expect(correction.previous == "3.9 million USD")
    #expect(correction.fields.value == "4.1")
    #expect(correction.fields.source == "mail_october_02")
    #expect(correction.fields.asOf.isEmpty)
    #expect(correction.mutation(.approve) == nil)
    let rejection = try #require(correction.mutation(.reject))
    #expect(rejection.route == "POST /trackers/work/company-metrics/records")
    #expect(
      rejection.body["op"]
        == .object([
          "type": .string("metric"), "decision": .string("reject"),
          "proposalId": .string(proposal.id), "recordId": .string(correction.id),
          "rev": .integer(1),
        ]))
    await inline.decide(.reject, on: correction)
    #expect(inline.notice == "The approved figure was kept.")
    #expect(inline.drafts.isEmpty)
    let data = try await workspace.read("/trackers/work/company-metrics")
    let page = try JSONDecoder().decode(TrackerPage.self, from: data)
    #expect(page.rows.first?.rev == 1)
    #expect(page.rows.first?.data["status"] == .string("approved"))
    #expect(page.rows.first?.data["value"] == .number(3.9))
    let remaining = try await workspace.openProposals()
    #expect(remaining.isEmpty)
    // Rejection does not advance an approved row. Even a replay of the open offer cannot revive it.
    await demo.daemon.suggest(proposal)
    for _ in 0..<2 {
      await inline.load()
      #expect(inline.drafts.isEmpty)
      #expect(inline.problem != nil)
    }
  }

  @Test func theOtherDeviceCannotDecideTheOldOfferAfterAnEdit() async throws {
    let (mac, first) = try await open(.scene("figures"))
    let phone = try await Demo(.scene("figures"), beside: mac, pace: .milliseconds(1))
    await phone.client.start()
    guard case .open(let second) = phone.client.phase else { throw CancellationError() }
    try await eventually("the second device is live") { second.link.isLive }
    let devices = [MetricApprovalModel(host: first), MetricApprovalModel(host: second)]
    for model in devices { await model.load() }
    let old = try #require(devices[0].drafts.first)
    #expect(devices[1].drafts == [old])
    var edited = old.fields
    edited.asOf = "2026-10-02"
    await devices[0].decide(.change(edited), on: old)
    let revised = try #require(devices[0].drafts.first)
    #expect(revised.rev == 2)
    #expect(revised.proposal != nil && revised.proposal != old.proposal)
    #expect(revised.fields == edited)
    #expect(revised.previous == "3.9 million USD")
    await devices[1].decide(.reject, on: old)
    #expect(devices[1].notice == MetricApprovalModel.conflict)
    #expect(devices[1].drafts == [revised])
    await devices[1].decide(.approve, on: revised)
    #expect(devices[1].notice == "Figure approved.")
    #expect(devices[1].drafts.isEmpty)
    let seen = await mac.daemon.seen
    let writes = seen.filter {
      $0.method == "POST" && $0.path == "/trackers/work/company-metrics/records"
    }
    #expect(Set(writes.map(\.device)).count == 2)
    #expect(!seen.contains { $0.path.hasSuffix("/resolve") })
    let ops = try writes.map { try JSONDecoder().decode(TrackerEditRequest.self, from: $0.body).op }
    let edits = ops.compactMap { op -> RecordMetric? in
      guard case .metric(let edit) = op else { return nil }
      return edit
    }
    #expect(edits.map(\.decision) == [.change, .reject, .approve])
    #expect(edits.map(\.rev) == [1, 1, 2])
    #expect(edits.first?.values == ["as_of": .string("2026-10-02")])
    #expect(edits.last?.proposalId == revised.proposal)
    #expect(edits.last?.values == nil)
  }

  @Test func aCardMustMatchTheOpenProposalAndItsRevision() async throws {
    let (demo, workspace) = try await open(.scene("figures"))
    let cards = await demo.daemon.cards
    let card = try #require(cards.first)
    let body = try ProposalModule.model(card)
    var otherRevision = body
    otherRevision.metricRev = 2
    var otherRecord = body
    otherRecord.recordId = "rec_01JZ0000000000000000000002"
    var otherDiff = body
    otherDiff.diff = "A new number"
    for invalid in [otherRevision, otherRecord, otherDiff] {
      let model = MetricApprovalModel(host: workspace, focus: .card(invalid))
      await model.load()
      #expect(model.problem != nil)
      #expect(model.drafts.isEmpty)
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

  @Test func aProposalCreatedDuringTheTrackerReadOwnsTheDecision() async throws {
    let host = FigureHost()
    let original = host.offer()
    host.beforeReturningPage = { host.proposals = [original] }
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    #expect(draft.proposal == original.id)
    await model.decide(.approve, on: draft)
    #expect(
      host.ops == [
        .metric(
          RecordMetric(
            recordId: draft.id, rev: draft.rev, proposalId: original.id, decision: .approve))
      ])
  }

  @Test func anOfferArrivingAfterLoadStopsADirectApproval() async throws {
    let host = FigureHost()
    let model = MetricApprovalModel(host: host)
    await model.load()
    let legacy = try #require(model.drafts.first)
    let correction = host.offer(correction: true)
    host.proposals = [correction]
    await model.decide(.approve, on: legacy)
    #expect(host.sent.isEmpty)
    #expect(model.notice == MetricApprovalModel.conflict)
    #expect(model.drafts.compactMap(\.proposal) == [correction.id])
  }

  @Test func aConflictLeavesBothOffersReviewableAtTheSameRevision() async throws {
    let host = FigureHost()
    host.row.origin = .owner
    let original = host.offer()
    let correction = host.offer(correction: true)
    host.proposals = [original]
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    host.proposals.append(correction)
    await model.decide(.approve, on: draft)
    #expect(model.notice == MetricApprovalModel.conflict)
    #expect(model.problem == nil)
    #expect(model.drafts.compactMap(\.proposal) == [original.id, correction.id])
    await model.load()
    let change = try #require(model.drafts.first { $0.proposal == correction.id })
    #expect(change.rev == draft.rev)
    #expect(change.rejection == .keepDraft)
    #expect(change.rejection.warning == "Rejecting this change keeps your draft.")
    await model.decide(.reject, on: change)
    #expect(model.notice == "Your draft was kept.")
    #expect(model.drafts == [draft])
    await model.decide(.approve, on: draft)
    #expect(model.notice == "Figure approved.")
    #expect(model.drafts.isEmpty)
    #expect(host.row.data["value"] == .number(3.9))
  }

  @Test func aFocusedCorrectionKeepsTheDraftEvenWithoutTheOriginalCardInView() async throws {
    let host = FigureHost()
    let correction = host.offer(correction: true)
    host.proposals = [correction]
    let model = MetricApprovalModel(host: host, focus: .suggestion(correction))
    await model.load()
    let draft = try #require(model.drafts.first)
    #expect(draft.rejection == .keepDraft)
    await model.decide(.reject, on: draft)
    #expect(model.notice == "Your draft was kept.")
    #expect(model.drafts.isEmpty)
    #expect(host.row.rev == draft.rev)
  }

  @Test func rejectingACorrectionFromTheSameMailKeepsTheUndatedDraft() async throws {
    let host = FigureHost()
    host.row.origin = .untrusted
    host.row.data["source"] = .string("October mail")
    host.row.data["as_of"] = nil
    let original = host.offer(marker: .bool(false))
    let correction = host.offer(correction: true, marker: .bool(true))
    host.proposals = [original, correction]
    host.row.data["value"] = nil
    host.row.data["unit"] = nil
    let model = MetricApprovalModel(host: host)
    await model.load()
    let first = try #require(model.drafts.first { $0.proposal == original.id })
    let replacement = try #require(model.drafts.first { $0.proposal == correction.id })
    #expect(first.fields.source == replacement.fields.source)
    #expect(first.fields.value != replacement.fields.value)
    #expect(first.rejection.warning == "Rejecting removes this draft from the tracker.")
    #expect(replacement.rejection.warning == "Rejecting this change keeps your draft.")
    let focused = MetricApprovalModel(host: host, focus: .suggestion(correction))
    await focused.load()
    #expect(focused.drafts == [replacement])
    await model.decide(.reject, on: replacement)
    #expect(model.notice == "Your draft was kept.")
    #expect(model.problem == nil)
    #expect(model.drafts == [first])
    #expect(host.row.rev == first.rev)
    #expect(host.row.data["value"] == nil)
  }

  @Test func aMalformedCorrectionFlagCannotOfferARejection() async {
    let host = FigureHost()
    host.proposals = [host.offer(marker: .string("false"))]
    let model = MetricApprovalModel(host: host)
    await model.load()
    #expect(model.problem != nil)
    #expect(model.drafts.isEmpty)
  }

  @Test func theFirstMailOfferWithProtectedFieldsStillRemovesItsDraft() async throws {
    let host = FigureHost()
    host.row.origin = .untrusted
    host.row.data["as_of"] = nil
    host.proposals = [host.offer()]
    host.row.data["value"] = nil
    host.row.data["unit"] = nil
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    #expect(draft.rejection == .removeDraft)
    await model.decide(.reject, on: draft)
    #expect(model.notice == "Draft rejected.")
    #expect(model.drafts.isEmpty)
  }

  @Test func anUnchangedReceiptMustMatchTheDraftRevision() async throws {
    let host = FigureHost()
    host.proposals = [host.offer(correction: true)]
    let model = MetricApprovalModel(host: host)
    await model.load()
    let draft = try #require(model.drafts.first)
    host.receipt = .object([
      "id": .string(draft.id), "rev": .integer(2), "change": .string("unchanged"),
    ])
    await model.decide(.reject, on: draft)
    #expect(model.notice == MetricApprovalModel.unconfirmed)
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
    for _ in 0..<2 {
      await model.load()
      #expect(model.drafts.isEmpty)
      #expect(model.problem != nil)
    }
    await model.decide(.reject, on: draft)
    #expect(host.sent.count == 1)
    host.staleRow = nil
    await model.load()
    #expect(model.problem == nil)
    #expect(model.drafts.isEmpty)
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

  var proposals: [ProposalRecord] = []
  private let correctionID = "prp_01JZ0000000000000000000002"

  func offer(correction: Bool = false, marker: JSONValue? = nil) -> ProposalRecord {
    var values = row.data
    values["status"] = nil
    values["as_of"] = values["as_of"] ?? .null
    if correction {
      values["value"] = .number(4.1)
      values["source"] = .string("October mail")
    }
    var metric: JSONObject = [
      "recordId": .string(row.id), "rev": .integer(Int64(row.rev)), "values": .object(values),
    ]
    metric["correction"] = marker
    return ProposalRecord(
      id: correction ? correctionID : "prp_01JZ0000000000000000000001",
      kind: .trackerField, target: "work/company-metrics", diff: "Review this figure.",
      origin: correction ? .untrusted : row.origin,
      source: .object(["metric": .object(metric)]), tainted: correction, state: .open, createdAt: 1)
  }

  func openProposals() async throws -> [ProposalRecord] { proposals }
  func suggestion(_ id: ProposalId) async throws -> ProposalRecord? {
    proposals.first { $0.id == id }
  }

  func read(_ path: String) async throws -> Data {
    if path == "/trackers" {
      let listed = TrackerListed(
        space: "work", slug: "company-metrics", rows: 1, private: false, updatedAt: 1)
      return try JSONEncoder().encode(TrackersAnswer(trackers: removed ? [] : [listed]))
    }
    #expect(path == "/trackers/work/company-metrics")
    let current = staleRow ?? row
    let rows = [current]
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
    case .metric(let edit) where edit.rev == row.rev && edit.recordId == row.id:
      guard proposals.contains(where: { $0.id == edit.proposalId }),
        edit.proposalId == correctionID || !proposals.contains(where: { $0.id == correctionID })
      else { throw DaemonError.refused(ErrorBody(code: .conflict, message: "", retryable: false)) }
      proposals.removeAll { $0.id == edit.proposalId }
      if edit.decision == .reject {
        if edit.proposalId == correctionID {
          change = .unchanged
        } else {
          removed = true
          row.rev += 1
          change = .removed
        }
      } else {
        #expect(edit.decision == .approve)
        revise(["status": .string("approved")])
        change = .changed
      }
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
