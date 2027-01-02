import Foundation
import XinuCards
import XinuProtocol

/// What the owner changes of one piece of work, before it is kept. Less of it holds with one tap (`/shrink`). More of
/// anything, or another way to report, is a new sheet to sign.
struct MandateEdit: Equatable {
  let mandate: MandateView
  private(set) var perDay: [GrantId: Int]
  private(set) var dayMicro: Int
  private(set) var monthMicro: Int
  var awayDays: Int
  var notAfter: Millis
  var report: MandateView.Report

  static let numbers = [1, 2, 3, 5, 10, 20, 50, 100, 200, 500, 1000]
  static let amounts =
    [500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, 20_000_000]
    + [50_000_000, 100_000_000, 200_000_000, 500_000_000]
  static let days = [1, 2, 3, 5, 7, 14, 30, 90]
  /// The Mac takes no end that is more than a year away, by its own clock.
  static let ends: [(days: Int, words: String)] = [
    (7, "in a week"), (30, "in a month"), (91, "in three months"),
    (182, "in half a year"), (364, "in a year"),
  ]

  init(_ mandate: MandateView) {
    self.mandate = mandate
    perDay = Dictionary(
      mandate.terms.compactMap { term in Self.most(term).map { (term.grant.grantId, $0) } },
      uniquingKeysWith: { first, _ in first })
    (dayMicro, monthMicro) = (mandate.balance.modelDayMicro, mandate.balance.modelMonthMicro)
    (awayDays, notAfter, report) = (mandate.awayDays, mandate.notAfter, mandate.report)
  }

  /// How often a day a term counts now. Its number may have gone down since it was signed.
  static func most(_ term: MandateTermView) -> Int? {
    guard let signed = term.grant.perDay else { return nil }
    let counts = term.leftToday.map { term.usedToday + $0 } ?? 0
    return counts > 0 ? min(signed, counts) : signed
  }

  /// Nobody counts what a server is told. One that ends after some uses keeps what is left of them, so it is not signed
  /// anew here and can only go down.
  static func numbers(for term: MandateTermView) -> [Int] {
    guard term.grant.operation != "disclose" else { return [] }
    guard term.grant.maxUses != nil else { return numbers }
    return most(term).map { now in numbers.filter { $0 <= now } } ?? []
  }

  // MARK: Changing it

  mutating func set(_ number: Int, on term: MandateTermView) {
    perDay[term.grant.grantId] = number
  }

  /// A month holds at least what one day may cost.
  mutating func set(day micro: Int) {
    dayMicro = micro
    monthMicro = max(monthMicro, micro)
  }

  mutating func set(month micro: Int) {
    monthMicro = micro
    dayMicro = min(dayMicro, micro)
  }

  // MARK: What it comes to

  private var before: MandateEdit { MandateEdit(mandate) }
  var isChanged: Bool { self != before }

  private var changed: [MandateTermView] {
    let before = before
    return mandate.terms.filter { perDay[$0.grant.grantId] != before.perDay[$0.grant.grantId] }
  }

  /// Whether anything goes beyond what the owner has signed. Then nothing of it holds before the signature.
  var needsSignature: Bool {
    let before = before
    let isMoreOften = changed.contains { term in
      let id = term.grant.grantId
      // Also the first number of one that had none: that is another term.
      guard let was = before.perDay[id], let now = perDay[id] else { return true }
      return now > was
    }
    return isMoreOften || dayMicro > before.dayMicro || monthMicro > before.monthMicro
      || awayDays > before.awayDays || notAfter > before.notAfter || report != before.report
  }

  /// What holds at once, against the revision that the owner looked at.
  var less: JSONObject {
    let before = before
    var body: JSONObject = ["baseRevision": .integer(Int64(mandate.revision))]
    let terms = changed.compactMap { term in
      perDay[term.grant.grantId].map {
        JSONValue.object([
          "grantId": .string(term.grant.grantId), "perDay": .integer(Int64($0)),
        ])
      }
    }
    if !terms.isEmpty { body["terms"] = .array(terms) }
    let numbers = [
      ("modelDayMicro", dayMicro, before.dayMicro),
      ("modelMonthMicro", monthMicro, before.monthMicro),
      ("awayDays", awayDays, before.awayDays), ("notAfter", notAfter, before.notAfter),
    ]
    for (name, now, was) in numbers where now != was { body[name] = .integer(Int64(now)) }
    return body
  }

  /// The sheet that would hold instead. It names every number, so that a sheet that waits from an earlier look takes on
  /// what stands here now.
  func draft(over waiting: ProposalId?) -> MandateDraft {
    MandateDraft(
      pendingId: waiting, mandateId: mandate.mandateId, bot: mandate.bot, space: mandate.space,
      add: changed.map { term in
        let grant = term.grant
        return TermDraft(
          tool: grant.tool, operation: grant.operation, subject: grant.subject,
          covers: grant.covers, perDay: perDay[grant.grantId], errand: grant.errand,
          coversTainted: grant.coversTainted, coversDisclosure: grant.coversDisclosure,
          codeSource: grant.codeSource)
      },
      balance: mandate.everyday
        ? nil : MandateBalance(modelDayMicro: dayMicro, modelMonthMicro: monthMicro),
      report: MandateDraft.Report(rawValue: report.rawValue), awayDays: awayDays,
      notAfter: notAfter)
  }
}
