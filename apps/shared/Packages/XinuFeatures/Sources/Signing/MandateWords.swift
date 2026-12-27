import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// What a bot may do alone, in full sentences. The signing sheet, the card and the list use them.
enum MandateWords {
  static func title(_ offer: MandateOffer, bot: String, now: Date) -> String {
    switch offer.why {
    case .more: "\(bot) needs more to go on"
    case .renewal:
      isOver(offer, now: now) ? again(offer, bot) : "Go on with what \(bot) does alone"
    case .number: "More times a day for \(bot)"
    case .signer: again(offer, bot)
    case .adoption: "Keep what you allowed \(bot) before"
    // Also after its key or somebody named on it has gone.
    case .restore: "Let \(bot) go on with what it did alone"
    case .new, .fromNowOn, .unknown:
      offer.sheet.everyday
        ? "What \(bot) may do without asking" : "Let \(bot) work on this alone"
    }
  }

  /// It rests, so the question is whether it begins again. Both buttons answer it.
  private static func again(_ offer: MandateOffer, _ bot: String) -> String {
    offer.sheet.everyday
      ? "Let \(bot) go on without asking?" : "Let \(bot) go on with this alone?"
  }

  /// What stands on the button. One gesture may sign several sheets.
  static func act(_ offers: [MandateOffer]) -> String {
    let goesOn = offers.allSatisfy { [.renewal, .signer, .restore, .adoption].contains($0.why) }
    return goesOn
      ? "Let it go on" : offers.count > 1 ? "Sign all \(offers.count)" : "Let it do this"
  }

  /// What a term counts for that is signed beside an act.
  static func place(_ sheet: VerifiedOffer, bot: String) -> String {
    switch (sheet.offer.why, sheet.sheet.everyday) {
    case (.number, true): "It changes the number on the list of what \(bot) may do without asking"
    case (.number, false): "It changes the number on the sheet of this work, and of no other"
    case (_, true): "It goes on the list of what \(bot) may do without asking"
    case (_, false): "It goes on the sheet of this work, and counts for no other"
    }
  }

  /// The sheet that counted until now is past its end.
  private static func isOver(_ offer: MandateOffer, now: Date) -> Bool {
    offer.changes.contains { change in
      guard change.field == "notAfter", case .integer(let end) = change.from else { return false }
      return Date(millis: Int(end)) <= now
    }
  }

  /// What rests until the owner signs. To put its card away then ends it, and the button says so.
  static func rests(_ offer: MandateOffer, now: Date) -> String? {
    guard offer.why == .signer || (offer.why == .renewal && isOver(offer, now: now)) else {
      return nil
    }
    return "Nothing is done under it until you sign."
  }

  static func afterEnd(bot: String) -> String {
    "If you end it, \(bot) does this only when you allow it again."
  }

  /// Who signed it, where that device was removed since.
  static func signer(_ offer: MandateOffer, now: Date) -> String? {
    offer.signer.map {
      "“\($0.device)” signed this, and that device was removed on"
        + " \(Words.moment(Date(millis: $0.removedAt), now: now)). Read it as if it were new."
    }
  }

  /// An everyday sheet has no amount of its own.
  static let shared = "Counts under your limits for all bots"

  static func money(_ micro: Int) -> String {
    (Double(micro) / 1_000_000).formatted(.currency(code: "USD"))
  }

  static func balance(_ sheet: MandateBody) -> String {
    sheet.everyday ? shared : balance(sheet.balance)
  }

  private static func balance(_ balance: MandateBalance) -> String {
    "At most \(money(balance.modelDayMicro)) a day and \(money(balance.modelMonthMicro)) a month"
  }

  static func report(_ report: MandateBody.Report) -> String {
    switch report {
    case .each: "Tells you of each thing it does"
    case .brief: "Tells you in the morning what it did"
    case .weekly: "Tells you once a week what it did"
    case .failures: "Tells you only when something went wrong"
    }
  }

  static func away(_ days: Int) -> String {
    days == 1
      ? "Stops acting when you have not been here for a day"
      : "Stops acting when you have not been here for \(days) days"
  }

  /// What the work reaches besides its terms. Nothing is said of what is empty.
  static func reach(_ reach: MandateReach) -> [ActionWords.Field] {
    let services = reach.uses.map { use in
      "\(use.name): \(use.operation.method) \(use.origin)\(use.operation.pathPrefix)"
        + (use.credential.map { ", with the key \($0.secret)" } ?? "")
    }
    let all: [(String, [String])] = [
      ("Services", services), ("Packages", reach.packages.map { [$0] } ?? []),
      ("Reads", reach.reads), ("Changes", reach.writes), ("Tools", reach.tools),
      ("Forms", reach.forms),
      ("Disk", reach.diskMb == 0 ? [] : ["\(reach.diskMb) MB"]),
    ]
    return all.filter { !$0.1.isEmpty }
      .map { ActionWords.Field(id: $0.0, name: $0.0, value: $0.1.joined(separator: "\n")) }
  }

  // MARK: What changes

  struct Change: Identifiable, Equatable {
    let id: Int
    let words: String
  }

  /// What differs from the sheet that counts now. New terms are shown whole, so only what goes is named here.
  static func changes(_ offer: MandateOffer, now: Date) -> [Change] {
    guard offer.baseRevision > 0 else { return [] }
    return offer.changes.compactMap { words($0, now: now) }.enumerated()
      .map { Change(id: $0.offset, words: $0.element) }
  }

  private static func words(_ change: MandateChange, now: Date) -> String? {
    if change.field == "term" {
      guard change.to == .null, case .object(let was) = change.from else { return nil }
      return "No longer: \(term(was))"
    }
    let value = { (json: JSONValue) in said(json, change.field, now) }
    return "\(name(change.field)): \(value(change.from)), from now on \(value(change.to))"
  }

  private static func term(_ fields: JSONObject) -> String {
    guard case .string(let tool)? = fields["tool"],
      case .string(let operation)? = fields["operation"],
      let subject = fields["subject"].flatMap(subject)
    else { return "one permission" }
    return "\(GrantWords.what(tool, operation)) \(GrantWords.subject(subject))"
  }

  private static func subject(_ value: JSONValue) -> Subject? {
    (try? JSONEncoder().encode(value)).flatMap {
      try? JSONDecoder().decode(Subject.self, from: $0)
    }
  }

  private static func name(_ field: String) -> String {
    switch field {
    case "purpose": "What it is for"
    case "balance.modelDayMicro": "Spending a day"
    case "balance.modelMonthMicro": "Spending a month"
    case "report": "Report"
    case "awayDays": "Days without you"
    case "notAfter": "End"
    default: field.hasPrefix("reach.") ? "Reach, \(field.dropFirst(6))" : field
    }
  }

  private static func said(_ value: JSONValue, _ field: String, _ now: Date) -> String {
    switch value {
    case .null: "nothing"
    case .string(let text): "“\(text)”"
    case .integer(let number):
      switch field {
      case "balance.modelDayMicro", "balance.modelMonthMicro": money(Int(number))
      case "notAfter": Words.moment(Date(millis: Int(number)), now: now)
      default: "\(number)"
      }
    case .array(let items):
      items.isEmpty ? "nothing" : items.map { said($0, field, now) }.joined(separator: ", ")
    default: (try? String(data: JSONEncoder().encode(value), encoding: .utf8)) ?? ""
    }
  }

  // MARK: What counts first

  /// Where a limit around the sheet is tighter than a number on it, that one counts (R-157).
  static func bounds(_ offer: MandateOffer) -> [String] {
    offer.bounds.map { bound in
      let whose = bound.limit.hasPrefix("bot_day:") ? "this bot" : "all bots"
      return switch bound.field {
      case "balance.modelDayMicro":
        "Your limit of \(money(bound.value)) a day for \(whose) counts first."
      case "balance.modelMonthMicro":
        "Your limit of \(money(bound.value)) a month for \(whose) counts first."
      default: "One permission counts at most \(bound.value) times a day, by a limit around it."
      }
    }
  }

  // MARK: The list

  static func state(_ mandate: MandateView, now: Date) -> String {
    switch mandate.state {
    case .inForce: "Until \(Words.moment(Date(millis: mandate.notAfter), now: now))"
    case .stopped: "Stopped"
    case .ended: "Ended"
    case .suspended where mandate.why == "time":
      "Ended \(Words.moment(Date(millis: mandate.notAfter), now: now)). Waits for your signature"
    case .suspended: suspended(mandate.why)
    case .unknown(let state): state
    }
  }

  private static func suspended(_ why: String?) -> String {
    switch why {
    case "restore": "Waits for your signature since the restore"
    case "signer_revoked": "Waits for your signature, for the device that signed it was removed"
    case "purged": "Waits for your signature, for something it named was deleted"
    case "no_terms": "Rests, for nothing is allowed on it any more"
    default: "Rests until you sign it again"
    }
  }

  static func left(_ mandate: MandateView) -> String {
    guard !mandate.everyday else { return shared }
    return "\(money(mandate.left.dayMicro)) left today,"
      + " \(money(mandate.left.monthMicro)) this month"
  }

  static func what(_ term: MandateTermView) -> String {
    "\(GrantWords.what(term.grant)) \(GrantWords.subject(term.grant.subject))"
  }

  static func often(_ most: Int?) -> String {
    most.map { "At most \($0) a day" } ?? "Any number a day"
  }

  static func days(_ count: Int) -> String { count == 1 ? "a day" : "\(count) days" }

  /// Within the sentence of the editor.
  static func report(_ report: MandateView.Report) -> String {
    switch MandateBody.Report(rawValue: report.rawValue) {
    case .some(let known): ActionWords.inSentence(Self.report(known))
    case nil: "reports in a way that this version does not know"
    }
  }

  static func term(_ term: MandateTermView) -> String {
    let what = what(term)
    return term.leftToday.map { "\(what) (\($0) left today)" } ?? what
  }
}
