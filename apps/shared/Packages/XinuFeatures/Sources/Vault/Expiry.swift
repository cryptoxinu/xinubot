import Foundation
import XinuProtocol

/// When a paper or a card runs out, in the ways in which people write it (L84, rule 27). The Mac reads them alike, for the
/// morning card (`expiry.ts`).
enum Expiry {
  private static let day: TimeInterval = 86_400
  /// So many days before its last one the page of the item says it: a paper takes months to replace.
  private static func lead(_ kind: VaultKind) -> Double {
    switch kind {
    case .identity: 214
    case .card: 30
    default: 14
    }
  }

  /// The line on the page of the item. Nil while its day is far, or where nobody can be sure of the date.
  static func line(_ item: VaultItem, now: Date) -> String? {
    guard let words = item.fields.first(where: { $0.name == "expiry" })?.value,
      let end = end(words)
    else { return nil }
    if end <= now { return "It ran out: \(words)." }
    return end.timeIntervalSince(now) <= lead(item.kind) * day ? "It runs out: \(words)." : nil
  }

  /// The first moment after the last day.
  static func end(_ words: String) -> Date? {
    let text = words.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if let m = text.wholeMatch(of: /(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/) {
      return after(m.1, Int(m.2), m.3)
    }
    if let m = text.wholeMatch(of: /(\d{1,2}) ?[\/.\-] ?(\d{4}|\d{2})/) {
      return after(m.2, Int(m.1), nil)
    }
    if let m = text.wholeMatch(of: /(\d{1,2})([\/.\-])(\d{1,2})([\/.\-])(\d{4})/), m.2 == m.4,
      let first = Int(m.1), let second = Int(m.3)
    {
      let isDayFirst = first > 12 || (m.2 == "." && second <= 12)
      return isDayFirst ? after(m.5, second, m.1) : after(m.5, first, m.3)
    }
    if let m = text.wholeMatch(
      of: /(?:(\d{1,2})\.? )?([a-z]{3,9})\.?(?: (\d{1,2}),?)? (\d{4})/),
      let month = months.firstIndex(of: String(m.2.prefix(3)))
    {
      return after(m.4, month + 1, m.1 ?? m.3)
    }
    return nil
  }

  private static let months = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
  ]

  private static func after(_ year: Substring, _ month: Int?, _ day: Substring?) -> Date? {
    guard let number = Int(year), let month, (1...12).contains(month) else { return nil }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let year = year.count == 2 ? 2000 + number : number
    guard let day else {
      // Without a day it is good to the end of its month.
      let isLast = month == 12
      return calendar.date(
        from: DateComponents(year: isLast ? year + 1 : year, month: isLast ? 1 : month + 1, day: 1))
    }
    let parts = DateComponents(year: year, month: month, day: Int(day))
    guard parts.isValidDate(in: calendar), let date = calendar.date(from: parts) else {
      return nil
    }
    return calendar.date(byAdding: .day, value: 1, to: date)
  }
}
