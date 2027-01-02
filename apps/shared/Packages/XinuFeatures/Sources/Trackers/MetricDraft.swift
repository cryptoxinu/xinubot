import Foundation
import XinuProtocol
import XinuStore

/// The fields the owner sees. The value comes from the row itself, without currency or display rounding.
struct MetricFields: Equatable {
  var metric: String
  var period: String
  var value: String
  var unit: String
  var asOf: String
  var source: String

  init(_ data: JSONObject) {
    func text(_ name: String) -> String {
      guard case .string(let text) = data[name] else { return "" }
      return text
    }
    metric = text("metric")
    period = text("period")
    unit = text("unit")
    asOf = text("as_of")
    source = text("source")
    switch data["value"] {
    case .integer(let number): value = String(number)
    case .number(let number) where number.isFinite: value = String(number)
    default: value = ""
    }
  }

  var problem: String? {
    if [metric, period, unit, source].contains(where: {
      $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }) {
      return "Add the metric, period, unit and source before approval."
    }
    guard number != nil else {
      return "Enter an exact number with a decimal point if needed, without separators."
    }
    guard hasValidDate else {
      return "Enter the date as year-month-day, for example 2026-09-30."
    }
    return nil
  }

  var hasValidDate: Bool {
    let day = Date.ISO8601FormatStyle().year().month().day()
    guard asOf.first != "0", let date = try? day.parse(asOf) else { return false }
    return day.format(date) == asOf
  }

  /// As with an imported cell, refuse an edit if converting it to a tracker number loses digits.
  private var number: JSONValue? {
    let locale = Locale(identifier: "en_US_POSIX")
    guard value.wholeMatch(of: /-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/) != nil,
      value.filter(\.isNumber).count <= 38,
      let n = Double(value), n.isFinite,
      let exact = Decimal(string: value, locale: locale),
      Decimal(string: String(n), locale: locale) == exact
    else { return nil }
    if let integer = Int64(value) { return .integer(integer) }
    return .number(n)
  }

  func changes(from old: Self) -> JSONObject {
    var changes: JSONObject = [:]
    if metric != old.metric { changes["metric"] = .string(metric) }
    if period != old.period { changes["period"] = .string(period) }
    if Double(value) != Double(old.value) { changes["value"] = number }
    if unit != old.unit { changes["unit"] = .string(unit) }
    if asOf != old.asOf { changes["as_of"] = .string(asOf) }
    if source != old.source { changes["source"] = .string(source) }
    return changes
  }

  var amount: String {
    guard !value.isEmpty else { return "No longer available" }
    return [value, unit].filter { !$0.isEmpty }.joined(separator: " ")
  }

  /// Tracker keys ignore case and runs of whitespace, including in older spellings of a metric.
  func sameKey(as other: Self) -> Bool {
    func folded(_ text: String) -> String {
      text.precomposedStringWithCompatibilityMapping.split(whereSeparator: \.isWhitespace)
        .joined(separator: " ").lowercased()
    }
    return folded(metric) == folded(other.metric) && folded(period) == folded(other.period)
  }
}

/// Decisions are bound to the immutable card that was tapped, including while its editor is open.
struct MetricDraft: Identifiable, Equatable {
  let space: Slug
  let id: RecordId
  let rev: Int
  let fields: MetricFields
  let previous: String?
  var proposal: ProposalId?
  var rejection: Rejection = .removeDraft
  var key: String { proposal ?? id }

  enum Rejection {
    case removeDraft, keepDraft, keepApproval

    // Two statements can share a source. Infer the outcome only for older, unmarked proposals.
    init(
      current: MetricFields, offered: MetricFields, owner: Bool, approved: Bool, correction: Bool?
    ) {
      if approved {
        self = .keepApproval
      } else if let correction {
        self = correction ? .keepDraft : .removeDraft
      } else if offered != current,
        owner || !current.value.isEmpty || !current.asOf.isEmpty || current.source != offered.source
      {
        self = .keepDraft
      } else {
        self = .removeDraft
      }
    }

    var warning: String {
      switch self {
      case .removeDraft: "Rejecting removes this draft from the tracker."
      case .keepDraft: "Rejecting this change keeps your draft."
      case .keepApproval: "Rejecting keeps the approved figure."
      }
    }

    var notice: String {
      switch self {
      case .removeDraft: "Draft rejected."
      case .keepDraft: "Your draft was kept."
      case .keepApproval: "The approved figure was kept."
      }
    }
  }

  enum Decision {
    case approve
    case change(MetricFields)
    case reject
  }

  func mutation(_ decision: Decision) -> Mutation? {
    var op: JSONObject = ["recordId": .string(id), "rev": .integer(Int64(rev))]
    // A proposal and its row are decided together. Rejecting a replacement must never delete the row.
    guard rejection == .removeDraft || proposal != nil else { return nil }
    if let proposal {
      op["type"] = .string("metric")
      op["proposalId"] = .string(proposal)
    }
    switch decision {
    case .approve:
      guard fields.problem == nil else { return nil }
      if proposal != nil {
        op["decision"] = .string("approve")
      } else {
        op["type"] = .string("upsert")
        op["values"] = .object(["status": .string("approved")])
      }
    case .change(let edited):
      let changes = edited.changes(from: fields)
      guard edited.problem == nil, !changes.isEmpty else { return nil }
      if proposal != nil {
        op["decision"] = .string("change")
      } else {
        op["type"] = .string("upsert")
      }
      op["values"] = .object(changes)
    case .reject:
      if proposal != nil {
        op["decision"] = .string("reject")
      } else {
        op["type"] = .string("remove")
      }
    }
    return Mutation(
      kind: .other, route: "POST /trackers/\(space)/company-metrics/records",
      body: ["op": .object(op)])
  }
}
