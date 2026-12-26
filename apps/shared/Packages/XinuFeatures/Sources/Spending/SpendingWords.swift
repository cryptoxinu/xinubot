import Foundation
import XinuCards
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

  /// What is left of a sign-in. What nobody says is said too, and is never a zero.
  static func left(of signIn: SignIns.SignIn, now: Date) -> String {
    if let until = signIn.freeAt, signIn.state != "ok" {
      return "Used up. Back \(at(until, now))."
    }
    var parts: [String] = []
    if let counted = signIn.left?.tokens ?? signIn.left?.requests {
      let again = counted.resetsAt.map { ", full again \(at($0, now))" } ?? ""
      if let of = counted.of, of > 0 {
        let part = Double(counted.left) / Double(of)
        parts.append("\(part.formatted(.percent.precision(.fractionLength(0)))) left\(again).")
      } else {
        parts.append("\(counted.left.formatted()) left\(again).")
      }
    }
    if let credit = signIn.left?.creditMicro ?? signIn.left?.sharedCreditMicro {
      let of = credit.of.map { " of \(Money.words($0))" } ?? ""
      parts.append("\(Money.words(credit.left))\(of) of your credit left.")
    }
    if parts.isEmpty { parts.append("\(provider(signIn.provider)) doesn’t say how much is left.") }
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
