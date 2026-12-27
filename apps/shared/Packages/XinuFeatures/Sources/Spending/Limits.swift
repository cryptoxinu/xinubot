import XinuProtocol
import XinuSync

/// One limit that the owner may set, in words.
struct SpendingLimit: Identifiable, Equatable {
  let key: String
  var id: String { key }

  static let month = SpendingLimit(key: "month")
  static let day = SpendingLimit(key: "day")
  static let away = SpendingLimit(key: "unattended_day")
  /// The part of the month that may go while the owner is away. It follows the limit of the month, so nobody sets it.
  static let awayInMonth = SpendingLimit(key: "unattended_month")
  /// Of one task, which the signed body names.
  static let task = SpendingLimit(key: "run")
  /// Those that everybody has. Without the first two nothing is spent at all.
  static let usual = [month, day, away]

  /// What is offered while the owner has set none.
  var suggested: Int {
    switch self {
    case .month: 100 * Money.dollar
    case .day: 10 * Money.dollar
    default: 2 * Money.dollar
    }
  }

  func title(_ name: (Slug) -> String) -> String {
    switch self {
    case .month: return "In a month"
    case .day: return "In a day"
    case .away: return "In a day while you are away"
    case .awayInMonth: return "In a month while you are away"
    case .task: return "For this task"
    default:
      let (kind, of) = parts
      return kind == "bot_day" ? "\(name(of)) in a day" : "\(Self.routine(of)) in a day"
    }
  }

  var line: String {
    switch self {
    case .month, .day: "All your bots together"
    case .away, .awayInMonth: "For what they do without you there"
    case .task: "It waits for this and then goes on"
    default: parts.kind == "bot_day" ? "This bot alone" : "This routine alone"
    }
  }

  /// "Allow $100 a month". The same words stand on the card, on the sheet and on its button.
  func allow(_ micro: Int) -> String {
    let amount = Money.words(micro)
    switch self {
    case .month: return "Allow \(amount) a month"
    case .day: return "Allow \(amount) a day"
    case .away: return "Allow \(amount) a day while you are away"
    case .task: return "Allow \(amount) for this task"
    default: return "Allow \(amount) a day for \(Self.routine(parts.of))"
    }
  }

  private var parts: (kind: String, of: String) {
    let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
    // The Mac says the key, and one that is empty must not end the app.
    return (parts.first ?? "", parts.count > 1 ? parts[1] : "")
  }

  static func routine(_ key: String) -> String {
    let name = key.split(separator: "/").last.map(String.init) ?? key
    return name.replacing("-", with: " ").replacing("_", with: " ").firstUpper
  }

  /// The steps of the two buttons beside an amount, in dollars.
  private static let ladder = [
    1, 2, 3, 5, 10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000,
  ].map { $0 * Money.dollar }

  static func next(_ amount: Int, up: Bool) -> Int? {
    up ? ladder.first { $0 > amount } : ladder.last { $0 < amount }
  }
}

extension String {
  var firstUpper: String { prefix(1).uppercased() + dropFirst() }
}

extension Usage {
  func limit(_ limit: SpendingLimit) -> Limit? { limits.first { $0.key == limit.key } }
}
