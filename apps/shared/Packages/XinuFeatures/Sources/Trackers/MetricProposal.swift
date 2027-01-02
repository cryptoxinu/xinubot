import Foundation
import XinuProtocol
import XinuSync

extension ProposalRecord {
  var isCompanyFigure: Bool {
    guard kind == .trackerField, target.hasSuffix("/company-metrics"),
      case .object(let source) = source
    else { return false }
    // Older tracker_field proposals carry only field differences. They have no review snapshot.
    return source["metric"] != nil
  }
}

/// A proposal has a snapshot of the offered values, not a second row. Never extract them from
/// the diff. An old card may only ask about the exact offer the owner saw there.
struct MetricProposal: Equatable {
  enum Focus: Equatable {
    case card(ProposalCard)
    case suggestion(ProposalRecord)

    var id: ProposalId {
      switch self {
      case .card(let card): card.proposalId
      case .suggestion(let record): record.id
      }
    }

    func matches(_ proposal: MetricProposal) -> Bool {
      switch self {
      case .card(let card):
        card.proposalId == proposal.id && card.recordId == proposal.record
          && card.metricRev == proposal.rev && card.diff == proposal.diff && card.items == nil
      case .suggestion(let record):
        (try? MetricProposal(record)) == proposal
      }
    }
  }

  let id: ProposalId
  let space: Slug
  let record: RecordId
  let rev: Int
  let fields: MetricFields
  let correction: Bool?
  let diff: String

  init(_ proposal: ProposalRecord) throws {
    let space = String(proposal.target.prefix(while: { $0 != "/" }))
    guard proposal.isCompanyFigure, proposal.state == .open,
      space.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil,
      proposal.target == "\(space)/company-metrics",
      case .object(let source) = proposal.source, case .object(let metric) = source["metric"],
      case .string(let record) = metric["recordId"],
      record.wholeMatch(of: /rec_[0-9A-HJKMNP-TV-Z]{26}/) != nil,
      case .integer(let revision) = metric["rev"], let rev = Int(exactly: revision), rev > 0,
      case .object(let values) = metric["values"],
      Set(values.keys) == ["metric", "period", "value", "unit", "source", "as_of"]
    else { throw DaemonError.unreadable }
    if let marker = metric["correction"] {
      guard case .bool(let correction) = marker else { throw DaemonError.unreadable }
      self.correction = correction
    } else {
      self.correction = nil
    }
    self.space = space
    self.id = proposal.id
    self.record = record
    self.rev = rev
    self.fields = MetricFields(values)
    self.diff = proposal.diff
  }
}
