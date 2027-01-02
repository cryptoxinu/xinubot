#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuVerify

  /// One approved row and a separate correction from newer mail, for both demo apps.
  extension FakeDaemon {
    public func offerCorrection(in thread: ThreadId) {
      let row = TrackerRow(
        id: id("rec"), rev: 1,
        data: [
          "metric": .string("Recurring revenue"), "period": .string("2026 Q3"),
          "value": .number(3.9), "unit": .string("million USD"), "as_of": .string("2026-09-30"),
          "source": .string("September ledger"), "status": .string("approved"),
        ], shown: [:], origin: .owner, updatedAt: now().millis)
      figure = row
      keep(
        RecordHistoryAnswer(
          id: row.id, space: "work", tracker: "company-metrics", title: "Recurring revenue",
          rev: row.rev, removed: false,
          revisions: [
            RecordRevision(
              rev: 1, at: row.updatedAt, by: "You", origin: .owner, change: .added,
              changes: [
                RecordChange(
                  field: "value", before: .null, after: .number(3.9), was: "", now: "3.9")
              ],
              evidence: [], undone: false)
          ]))
      var values = row.data
      values["value"] = .number(4.1)
      values["source"] = .string("mail_october_02")
      values["as_of"] = .null
      offer(row, values, in: thread)
    }

    private func offer(_ row: TrackerRow, _ values: JSONObject, in thread: ThreadId) {
      let proposal = id("prp")
      let diff =
        row.origin == .owner && row.data["status"] == .string("approved")
        ? "Recurring revenue, 2026 Q3\n- 3.9\n+ 4.1" : "Review the revised draft."
      let source: JSONObject = [
        "threadId": .string(thread), "bot": .string("poppy"),
        "metric": .object([
          "recordId": .string(row.id), "rev": .integer(Int64(row.rev)),
          "values": .object(values.filter { $0.key != "status" }),
        ]),
      ]
      suggest(
        ProposalRecord(
          id: proposal, kind: .trackerField, target: "work/company-metrics",
          diff: diff, origin: .untrusted, source: .object(source), tainted: true,
          state: .open, createdAt: now().millis))
      var body = ProposalCard(proposalId: proposal, diff: diff, recordId: row.id)
      body.metricRev = row.rev
      add(
        card: CardRecord(
          id: id("crd"), threadId: thread, state: .open, createdBy: .engine,
          body: .proposal(body)))
    }

    func figures(_ path: [String]) throws -> Data {
      if path == ["trackers"] {
        let tracker = TrackerListed(
          space: "work", slug: "company-metrics", rows: 1,
          private: false, updatedAt: now().millis)
        return try json(TrackersAnswer(trackers: trackerList() + (figure == nil ? [] : [tracker])))
      }
      guard path == ["trackers", "work", "company-metrics"], let figure else {
        throw refusal(.notFound)
      }
      return try json(
        TrackerPage(
          space: "work", slug: "company-metrics", fields: [],
          key: ["metric", "period"], protected: ["value", "unit"], ownerOnly: ["status", "as_of"],
          writers: [], private: false, views: ["approved", "drafts"], columns: [], rows: [figure],
          total: 1))
    }

    func decideFigure(_ op: RecordEdit, by device: DeviceId) throws -> Data {
      guard case .metric(let edit) = op, var row = figure, row.id == edit.recordId,
        row.rev == edit.rev,
        let index = suggestions.firstIndex(where: { $0.id == edit.proposalId && $0.state == .open }
        ),
        let card = cards.first(where: { proposal(in: $0) == edit.proposalId }),
        case .object(let source) = suggestions[index].source,
        case .object(let metric) = source["metric"], case .object(let values) = metric["values"]
      else { throw refusal(.conflict) }

      let change: RecordWritten.Change
      if edit.decision == .reject {
        if row.data["status"] == .string("approved") {
          change = .unchanged
        } else {
          row.rev += 1
          figure = nil
          change = .removed
        }
      } else {
        guard var history = records.page(row.id, after: nil) else {
          throw refusal(.notFound)
        }
        let before = row.data
        row.data = values.merging(edit.values ?? [:]) { _, edited in edited }
        guard case .string = row.data["as_of"] else { throw refusal(.invalidArgument) }
        row.data["status"] = .string(edit.decision == .approve ? "approved" : "draft")
        row.rev += 1
        row.updatedAt = now().millis
        let changes = row.data.filter { before[$0.key] != $0.value }.map { field, value in
          RecordChange(field: field, before: before[field] ?? .null, after: value, was: "", now: "")
        }
        history.rev = row.rev
        history.revisions.insert(
          RecordRevision(
            rev: row.rev, at: row.updatedAt, by: "You",
            origin: .owner, change: .changed, changes: changes, evidence: [], undone: false), at: 0)
        keep(history)
        figure = row
        change = .changed
      }
      suggestions[index].state = edit.decision == .reject ? .rejected : .accepted
      suggestions[index].decidedBy = device
      append(.proposalResolved(ProposalChanged(proposal: suggestions[index])), in: nil)
      resolve(card.id, by: device)
      if edit.decision == .change { offer(row, row.data, in: card.threadId) }
      return try json(RecordWritten(id: row.id, rev: row.rev, change: change))
    }
  }
#endif
