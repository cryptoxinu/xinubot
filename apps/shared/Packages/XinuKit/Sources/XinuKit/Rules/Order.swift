import Foundation
import XinuProtocol

/// Which of some labels came first: "Dec 2026", "März", "2025", "Fri", "Q4", "KW 51", "22:30". `order.ts` of the host
/// does the same. A month without its year turns into the next year only where the labels leave no other way.
enum Order {
  private static func numbered(_ lists: String...) -> [String: Int] {
    var out: [String: Int] = [:]
    for list in lists {
      for (i, name) in list.split(separator: " ").enumerated() { out[String(name)] = i }
    }
    return out
  }
  private static let months = numbered(
    "jan feb mar apr may jun jul aug sep oct nov dec",
    "january february march april may june july august september october november december",
    "januar februar märz april mai juni juli august september oktober november dezember",
    "jän feb mär apr mai jun jul aug sept okt nov dez", "jänner feb mrz"
  )
  private static let weekdays = numbered(
    "mon tue wed thu fri sat sun", "monday tuesday wednesday thursday friday saturday sunday",
    "mo di mi do fr sa so", "montag dienstag mittwoch donnerstag freitag samstag sonntag",
    "mon tues wed thur fri sonnabend sun", "mon tue wed thurs"
  )
  private static let weeks: Set<String> = ["week", "wk", "w", "kw", "cw", "woche"]
  /// Words that say nothing of when: "1st", "2026 so far".
  private static let idle: Set<String> = [
    "st", "nd", "rd", "th", "of", "so", "far", "est", "bisher",
  ]
  /// The first letters of the days and of the months.
  private static let letters: Set<String> = ["mtwtfss", "smtwtfs", "mdmdfss", "jfmamjjasond"]

  /// One label in parts: each is a letter for what it is, with its number. "11 March 2027" is N, M and Y.
  private struct Label {
    var form = ""
    var n: [Int] = []

    init?(_ text: String) {
      let parts = Label.parts(text)
      for (i, part) in parts.enumerated() {
        let next = i + 1 < parts.count ? Int(parts[i + 1]) : nil
        if part.utf8.first.map({ (48...57).contains($0) }) == true {
          if i > 0, parts[i - 1] == "q", form.hasSuffix("Q") { continue }
          guard let number = Int(part) else { return nil }
          put(part.utf8.count == 4 && (1900..<2100).contains(number) ? "Y" : "N", number)
        } else if let month = Order.months[part] {
          put("M", month)
        } else if let day = Order.weekdays[part] {
          // The day of the week beside a date says nothing more.
          if parts.count == 1 { put("D", day) }
        } else if part == "q", let next, (1...4).contains(next) {
          put("Q", next - 1)
        } else if Order.weeks.contains(part) {
          put("W", 0)
        } else if !Order.idle.contains(part) {
          return nil
        }
      }
      if n.isEmpty || n.count > 3 { return nil }
    }

    private mutating func put(_ kind: String, _ number: Int) {
      form += kind
      n.append(number)
    }

    /// The runs of letters and of digits.
    private static func parts(_ text: String) -> [String] {
      var out: [String] = []
      var before = 0
      for c in text.lowercased().precomposedStringWithCanonicalMapping.unicodeScalars {
        let kind = ("0"..."9").contains(c) ? 1 : isLetter(c) ? 2 : 0
        if kind != 0 {
          if kind == before {
            out[out.count - 1].unicodeScalars.append(c)
          } else {
            out.append(String(c))
          }
        }
        before = kind
      }
      return out
    }
    private static func isLetter(_ c: Unicode.Scalar) -> Bool {
      switch c.properties.generalCategory {
      case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: true
      default: false
      }
    }
  }

  /// A place for one label, and after how many the count begins anew; 0 where it never does.
  private struct Reading {
    var turn: Int
    var at: ([Int]) -> Int?
  }

  private static func inYear(_ month: Int, _ day: Int) -> Int? {
    (0..<12).contains(month) && (1...31).contains(day) ? month * 31 + day - 1 : nil
  }
  private static func dated(_ year: Int, _ month: Int, _ day: Int) -> Int? {
    inYear(month, day).map { (year < 100 ? 2000 + year : year) * 372 + $0 }
  }

  private static func readings(_ form: String) -> [Reading] {
    switch form {
    case "Y": [Reading(turn: 0) { $0[0] }]
    // "2025/26" is a season and "2026/11" a month.
    case "YN":
      [
        Reading(turn: 0) { $0[1] == ($0[0] + 1) % 100 ? $0[0] : nil },
        Reading(turn: 0) { (1...12).contains($0[1]) ? $0[0] * 12 + $0[1] : nil },
      ]
    case "M": [Reading(turn: 12) { $0[0] }]
    case "MY": [Reading(turn: 0) { $0[1] * 12 + $0[0] }]
    case "YM": [Reading(turn: 0) { $0[0] * 12 + $0[1] }]
    case "NMY", "NMN": [Reading(turn: 0) { dated($0[2], $0[1], $0[0]) }]
    case "MNY": [Reading(turn: 0) { dated($0[2], $0[0], $0[1]) }]
    case "NM": [Reading(turn: 372) { inYear($0[1], $0[0]) }]
    // "Dec 25" is a day to one writer and a year to another.
    case "MN":
      [
        Reading(turn: 372) { inYear($0[0], $0[1]) },
        Reading(turn: 0) { $0[1] < 100 ? $0[1] * 12 + $0[0] : nil },
      ]
    // "3/11" is a day in March and one in November.
    case "NN":
      [
        Reading(turn: 372) { inYear($0[1] - 1, $0[0]) },
        Reading(turn: 372) { inYear($0[0] - 1, $0[1]) },
      ]
    case "NNY":
      [
        Reading(turn: 0) { dated($0[2], $0[1] - 1, $0[0]) },
        Reading(turn: 0) { dated($0[2], $0[0] - 1, $0[1]) },
      ]
    case "D": [Reading(turn: 7) { $0[0] }]
    case "Q": [Reading(turn: 4) { $0[0] }]
    case "QY": [Reading(turn: 0) { $0[1] * 4 + $0[0] }]
    case "YQ": [Reading(turn: 0) { $0[0] * 4 + $0[1] }]
    case "WN": [Reading(turn: 52) { (1...53).contains($0[1]) ? min($0[1], 52) - 1 : nil }]
    case "WNY": [Reading(turn: 0) { $0[2] * 53 + $0[1] }]
    default: []
    }
  }

  /// How well places that turn stand from the first to the last: 3 where each follows the one before, 0 where they do
  /// not.
  private static func fits(_ places: [Int], _ turn: Int) -> Int {
    let pairs = zip(places, places.dropFirst()).map {
      (from: $0, step: ($1 - $0 + turn) % turn, to: $1)
    }
    if pairs.allSatisfy({ $0.step == 1 }) { return 3 }
    if pairs.contains(where: { $0.step == 0 }) || pairs.reduce(0, { $0 + $1.step }) >= turn {
      return 0
    }
    return pairs.allSatisfy { $0.to >= $0.from || $0.step == 1 } ? 2 : 1
  }

  /// Numbers that put the labels in their order, or nil where they could stand either way.
  private static func ordered(_ places: [Int], _ turn: Int) -> [Int]? {
    // Of two rows with one year, either may be the older one.
    if turn == 0 { return Set(places).count == places.count ? places : nil }
    let (there, back) = (fits(places, turn), fits(places.reversed(), turn))
    if there > back { return Array(places.indices) }
    return back > 0 && (there == 0 || back - there > 1) ? places.indices.map { -$0 } : nil
  }

  private static func minutes(_ text: String) -> Int? {
    let form = /([0-9]{1,2})(?::([0-9]{2}))?\s?(am|pm|uhr|h)?/
    guard let found = text.lowercased().wholeMatch(of: form), let hour = Int(found.1), hour <= 24
    else { return nil }
    let minute = found.2.flatMap { Int($0) } ?? 0
    if minute > 59 { return nil }
    switch found.3 {
    case "am": return hour % 12 * 60 + minute
    case "pm": return (hour % 12 + 12) * 60 + minute
    case nil where found.2 == nil: return nil
    default: return hour * 60 + minute
    }
  }

  private static func all<T, U>(_ list: [T], _ read: (T) -> U?) -> [U]? {
    var out: [U] = []
    for x in list {
      guard let found = read(x) else { return nil }
      out.append(found)
    }
    return out
  }

  /// Where each label stands in time, as numbers to sort by. Nil where they do not say, or where they fit two orders.
  /// `along` is an axis: there "Run 1" and "Run 2", and bare numbers, stand in their order too.
  static func places(_ labels: [String], along: Bool) -> [Double]? {
    if let days = all(labels, { Moment.day(.string($0)) }) {
      return days.map { Double($0.instant) }
    }
    let plain = labels.map {
      $0.replacing(/\s*(?:\([^()]*\)|\*+)\s*$/, with: "").trimmingCharacters(
        in: .whitespacesAndNewlines)
    }
    if along, let clock = all(plain, minutes) { return ordered(clock, 1440)?.map(Double.init) }
    if let read = all(plain, { Label($0) }), let form = read.first?.form,
      read.allSatisfy({ $0.form == form })
    {
      // A bare "11.03" in a cell may be an amount.
      let ways = form == "NN" && !along ? [] : readings(form)
      let found = ways.compactMap { way in
        all(read, { way.at($0.n) }).map { ordered($0, way.turn).map(ranks) }
      }
      if let one = found.first {
        return found.allSatisfy { $0 == one } ? one?.map(Double.init) : nil
      }
    }
    return along ? counted(plain) : nil
  }

  /// 0 for the first, 1 for the next: two readings that give the same order are one.
  private static func ranks(_ places: [Int]) -> [Int] {
    let sorted = Set(places).sorted()
    return places.map { sorted.firstIndex(of: $0) ?? 0 }
  }

  /// "Run 1", "Run 2", "5 km": the same words around a number.
  private static func counted(_ labels: [String]) -> [Double]? {
    if letters.contains(labels.joined().lowercased()) { return labels.indices.map(Double.init) }
    let form = /([^0-9]*)([0-9]{1,9}(?:\.[0-9]{1,9})?)([^0-9]*)/
    // Where a count runs down to now: "3 days ago", "T-3".
    let down = /(?:^|\P{L})(?:ago|vor|before|left|to go|bis|until)(?:\P{L}|$)|[\-−–]\s?$/
    guard let parts = all(labels, { $0.lowercased().wholeMatch(of: form) }),
      let first = parts.first,
      parts.allSatisfy({ $0.1 == first.1 && $0.3 == first.3 }),
      String(first.1).firstMatch(of: down) == nil, String(first.3).firstMatch(of: down) == nil,
      let numbers = all(parts, { Double($0.2) })
    else { return nil }
    let pairs = zip(numbers, numbers.dropFirst())
    return pairs.allSatisfy { $0 < $1 } || pairs.allSatisfy { $0 > $1 } ? numbers : nil
  }
}
