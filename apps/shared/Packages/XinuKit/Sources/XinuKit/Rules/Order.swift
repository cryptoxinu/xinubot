import Foundation
import XinuProtocol

/// Which of some labels came first (R-405). Code knows it in two cases only: each label is a date with its year ("Dec
/// 2026", "2025/26", "KW 51 2026"), or they are months, days of the week or quarters in even steps ("Dec", "Nov",
/// "Oct"). Nothing else has an order, plain numbers and clocks neither: a wrong guess turns a fall into a rise.
/// `order.ts` of the host does the same.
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
      // "Dec '26"
      let full = text.replacing(/(^|\s)['’‘]([0-9]{2})(?![0-9])/) { "\($0.1)20\($0.2)" }
      for c in full.lowercased().precomposedStringWithCanonicalMapping.unicodeScalars {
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

  private static func dated(_ year: Int, _ month: Int, _ day: Int) -> Int? {
    (0..<12).contains(month) && (1...31).contains(day) ? year * 372 + month * 31 + day - 1 : nil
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
    case "NMY": [Reading(turn: 0) { dated($0[2], $0[1], $0[0]) }]
    case "MNY": [Reading(turn: 0) { dated($0[2], $0[0], $0[1]) }]
    // "3/11/2027" is a day in March and one in November.
    case "NNY":
      [
        Reading(turn: 0) { dated($0[2], $0[1] - 1, $0[0]) },
        Reading(turn: 0) { dated($0[2], $0[0] - 1, $0[1]) },
      ]
    case "D": [Reading(turn: 7) { $0[0] }]
    case "Q": [Reading(turn: 4) { $0[0] }]
    case "QY": [Reading(turn: 0) { $0[1] * 4 + $0[0] }]
    case "YQ": [Reading(turn: 0) { $0[0] * 4 + $0[1] }]
    case "WNY": [Reading(turn: 0) { (1...53).contains($0[1]) ? $0[2] * 53 + $0[1] : nil }]
    default: []
    }
  }

  /// The place of each label among all, or nil where they could stand either way.
  private static func ordered(_ places: [Int], _ turn: Int) -> [Int]? {
    // Of two rows with one year, either may be the older one.
    if turn == 0 { return Set(places).count == places.count ? ranks(places) : nil }
    let steps = zip(places, places.dropFirst()).map { ($1 - $0 + turn) % turn }
    guard let step = steps.first else { return [0] }
    if step == 0 || steps.contains(where: { $0 != step }) { return nil }
    let there = Array(places.indices)
    let back = Array(there.reversed())
    if step == 1 { return there }
    if places.count == 2 {
      // "Jan", "Jun" rise in one year. "Jan", "Dec" may be a year, or a month and the one before it.
      if places[1] > places[0] { return 2 * step <= turn ? there : nil }
      return step == turn - 1 ? back : nil
    }
    let small = min(step, turn - step)
    if 2 * step == turn || (small > 1 && small * steps.count >= turn) { return nil }
    return 2 * step < turn ? there : back
  }

  private static func all<T, U>(_ list: [T], _ read: (T) -> U?) -> [U]? {
    var out: [U] = []
    for x in list {
      guard let found = read(x) else { return nil }
      out.append(found)
    }
    return out
  }

  /// The place of each label, 0 for the first in time. Nil where they do not say, or where they fit two orders.
  static func places(_ labels: [String]) -> [Int]? {
    if labels.isEmpty { return [] }
    if let days = all(labels, { Moment.day(.string($0)) }) { return ranks(days.map(\.instant)) }
    let read = all(labels) {
      Label(
        $0.replacing(/\s*(?:\([^()]*\)|\*+)\s*$/, with: "")
          .trimmingCharacters(in: .whitespacesAndNewlines))
    }
    guard let read, let form = read.first?.form, read.allSatisfy({ $0.form == form }) else {
      return nil
    }
    let found = readings(form).compactMap { way in
      all(read, { way.at($0.n) }).map { ordered($0, way.turn) }
    }
    guard let one = found.first else { return nil }
    return found.allSatisfy { $0 == one } ? one : nil
  }

  /// 0 for the first, 1 for the next: two readings that give the same order are one.
  private static func ranks(_ places: [Int]) -> [Int] {
    let sorted = Set(places).sorted()
    let rank = Dictionary(uniqueKeysWithValues: sorted.enumerated().map { ($1, $0) })
    return places.map { rank[$0] ?? 0 }
  }
}
