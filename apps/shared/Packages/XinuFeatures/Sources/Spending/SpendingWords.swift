import Foundation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The numbers of the spending as sentences.
enum SpendingWords {
  /// "At this week’s pace it is reached on the 19th."
  static func pace(_ limit: Usage.Limit) -> String? {
    if limit.leftMicro <= 0 {
      return "It is reached. Your bots wait until it is higher, or until it starts anew."
    }
    guard let day = limit.reachedOn.flatMap(date) else { return nil }
    return "At this week’s pace it is reached on \(day.formatted(.dateTime.day().month(.wide)))."
  }

  /// Beside each limit stands when it is reached, or that it is not.
  static func standing(_ limit: Usage.Limit) -> String {
    if let pace = pace(limit) { return pace }
    return limit.limit.contains("month")
      ? "At this week’s pace it is not reached this month."
      : "At this week’s pace it is not reached today."
  }

  /// From here on the Mac says that a limit is near, and lets routines wait.
  static func isNear(_ limit: Usage.Limit) -> Bool { used(limit) >= 80 }

  /// In whole percent, with what is held for requests that are out right now.
  static func used(_ limit: Usage.Limit) -> Int {
    guard limit.ceilingMicro > 0 else { return 100 }
    return (limit.spentMicro + limit.heldMicro) * 100 / limit.ceilingMicro
  }

  /// Which routines wait where a limit of all bots stands now. Nil: none does.
  static func waits(_ limits: [Usage.Limit]) -> String? {
    let ofAll = [SpendingLimit.month, .day, .away, .awayInMonth].map(\.key)
    switch limits.filter({ ofAll.contains($0.key) }).map(used).max() ?? 0 {
    case 100...: return "A limit is reached, so every routine waits."
    case 90..<100: return "A limit is near, so only the most important routines still run."
    case 80..<90: return "A limit is near, so routines that can wait do so now."
    default: return nil
    }
  }

  static let routines =
    "Routines stop before that, so that something is left for you: one that can wait at 80 percent, an ordinary one at 90, and only the most important ones go on to the end."

  /// "$100, until now $50". Only the first of them is signed.
  static func changed(from now: Int?, to amount: Int) -> String {
    guard let now, now != amount else { return Money.words(amount) }
    return "\(Money.words(amount)), until now \(Money.words(now))"
  }

  /// "about $2.30" where the provider did not say all of it.
  static func cost(_ micro: Int, estimated: Bool?) -> String {
    estimated == true ? "about \(Money.words(micro))" : Money.words(micro)
  }

  /// A space whose bots have nobody else to turn to when that one does not answer.
  static func onlyOne(_ space: Slug, _ provider: String) -> String {
    "In \(Words.space(space)) only \(self.provider(provider)) may answer. When it is out, your bots wait there."
  }

  static func left(_ limit: Usage.Limit) -> String {
    "\(Money.words(max(0, limit.leftMicro))) left of \(Money.words(limit.ceilingMicro))"
  }

  /// What stands below an amount that was not signed.
  static func notYet(_ now: Int?) -> String {
    now.map { "Now it is \(Money.words($0)). Waits for your OK." }
      ?? "Only a suggestion. Waits for your OK."
  }

  /// "once", "6 times".
  static func times(_ count: Int) -> String { count == 1 ? "once" : "\(count) times" }

  /// The most that the requests which are out right now can still cost on top.
  static func overrun(_ micro: Int) -> String? {
    micro > 0 ? "What runs right now can add up to \(Money.words(micro))." : nil
  }

  static func assumed(_ assumed: Usage.Assumed?) -> String? {
    guard let assumed, assumed.count > 0 else { return nil }
    let requests = assumed.count == 1 ? "1 request" : "\(assumed.count) requests"
    return
      "\(requests) ended without an answer and are counted as free. At most \(Money.words(assumed.wouldCostMicro))."
  }

  /// Less than a fifth is left of what the owner paid in.
  static func isLow(_ signIn: SignIns.SignIn) -> Bool {
    guard let credit = signIn.left?.creditMicro ?? signIn.left?.sharedCreditMicro,
      let of = credit.of,
      of > 0
    else { return false }
    return credit.left * 100 <= of * 20
  }

  /// What is left of a sign-in. What nobody says is said too, and is never a zero.
  static func left(of signIn: SignIns.SignIn, now: Date) -> String {
    if let until = signIn.freeAt, signIn.state != "ok", signIn.account == nil {
      return "Used up. Back \(at(until, now))."
    }
    var parts: [String] = []
    if let account = signIn.account {
      switch account.role {
      case .active?: parts.append("Active ·")
      case .backup?: parts.append("Backup ·")
      default: break
      }
      parts.append("\(account.words).")
    } else if let counted = signIn.left?.tokens ?? signIn.left?.requests {
      let again = counted.resetsAt.map { ", full again \(at($0, now))" } ?? ""
      if let of = counted.of, of > 0 {
        let part = Percent.words(part: Double(counted.left) / Double(of))
        parts.append("\(part) left\(again).")
      } else {
        parts.append("\(counted.left.formatted()) left\(again).")
      }
    }
    if let credit = signIn.left?.creditMicro ?? signIn.left?.sharedCreditMicro {
      let of = credit.of.map { " of \(Money.words($0))" } ?? ""
      parts.append("\(Money.words(credit.left))\(of) of your credit left.")
    }
    let hasCredit = signIn.left?.creditMicro != nil || signIn.left?.sharedCreditMicro != nil
    if signIn.account == nil, signIn.left?.tokens == nil, signIn.left?.requests == nil, !hasCredit {
      parts.append("\(provider(signIn.provider)) doesn’t say how much is left.")
    }
    if signIn.paidBy == "request", !hasCredit { parts.append("No credit entered.") }
    if signIn.today.requests > 0 {
      let count = signIn.today.requests
      parts.append(count == 1 ? "1 request today." : "\(count.formatted()) requests today.")
    }
    return parts.joined(separator: " ")
  }

  /// `at 18:00`, or `on 3 May at 18:00`.
  private static func at(_ millis: Millis, _ now: Date) -> String {
    let date = Date(millis: millis)
    let time = date.formatted(date: .omitted, time: .shortened)
    if Calendar.current.isDate(date, inSameDayAs: now) { return "at \(time)" }
    return "on \(date.formatted(.dateTime.day().month(.abbreviated))) at \(time)"
  }

  private static let companies = ["anthropic": "Anthropic", "google": "Google", "openai": "OpenAI"]

  static func provider(_ slug: String) -> String {
    companies[slug] ?? Words.space(slug)
  }

  static func date(_ day: String) -> Date? {
    let parts = day.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return nil }
    return Calendar.current.date(
      from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
  }
}
