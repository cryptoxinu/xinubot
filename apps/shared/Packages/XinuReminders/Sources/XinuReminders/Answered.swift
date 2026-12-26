import Foundation
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// What the owner said to one firing, until the Mac has it. This device acts on it at once, so that nothing that is done
/// rings again and what was put off does.
struct Answered: Sendable, Equatable {
  let route: String
  /// Nil: whichever came last, and which one that is only the Mac knows.
  let firing: String?
  let state: ReminderStateRequest.State
  let until: String?
  /// The other time of a change, as a clock shows it.
  let at: String?
  let text: String?
  let card: CardId?
  let said: Date

  init?(_ mutation: Mutation, said: Date) {
    let route = mutation.route
    guard route.hasPrefix("POST /reminders/"), route.hasSuffix("/state"),
      case .string(let state)? = mutation.body["state"]
    else { return nil }
    let word = { (name: String) -> String? in
      if case .string(let value)? = mutation.body[name] { value } else { nil }
    }
    self.route = route
    firing = word("firingId")
    self.state = ReminderStateRequest.State(rawValue: state)
    until = word("until")
    at = word("at")
    text = word("text")
    card = mutation.cardId
    self.said = said
  }

  /// Nil for one that the Mac has, or did not take: then its list is right.
  init?(_ item: OutboxItem) {
    guard [.queued, .sending].contains(item.state) else { return nil }
    self.init(item.mutation, said: Date(millis: item.createdAt))
  }

  /// The notice of this device for what was put off. There is one for each firing, as a second snooze moves the first.
  var standIn: String? { firing.map { FiringNotice.id(of: "\($0):later") } }

  /// Whether this firing must not ring as the Mac still has it.
  func ends(_ other: FiringNotice) -> Bool {
    guard other.route == route else { return false }
    // Another time takes the place of all that would have come.
    if state == .remove || (state == .edit && at != nil) { return true }
    return isOver && firing.map(FiringNotice.root) == FiringNotice.root(of: other.firing)
  }

  /// Done, put off, removed, or given another time.
  private var isOver: Bool {
    switch state {
    case .done, .snooze, .remove: true
    case .edit: at != nil
    default: false
    }
  }

  /// When it rings instead, or nil when it does not.
  func again(in calendar: Calendar) -> NoticeTime? {
    switch state {
    case .snooze: until.flatMap { Self.time($0, from: said, in: calendar) }
    case .edit: at.flatMap { Self.clock($0, in: calendar) }
    default: nil
    }
  }

  /// `10m`, `1h`, `tomorrow` at nine, or a local date and time, as the route of the state takes them.
  static func time(_ until: String, from said: Date, in calendar: Calendar) -> NoticeTime? {
    if until == "tomorrow" {
      guard let day = calendar.date(byAdding: .day, value: 1, to: said),
        let nine = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day)
      else { return nil }
      return .clock(calendar.dateComponents(clockParts, from: nine))
    }
    if let unit = until.last, let count = Int(until.dropLast()), count > 0 {
      switch unit {
      case "m": return .at(said + TimeInterval(count * 60))
      case "h": return .at(said + TimeInterval(count * 3600))
      default: return nil
      }
    }
    return clock(until, in: calendar)
  }

  static let clockParts: Set<Calendar.Component> = [
    .era, .year, .month, .day, .hour, .minute, .second,
  ]

  /// `2027-03-14T09:00`, as the clock of this device shows it, in whichever calendar its owner counts.
  static func clock(_ local: String, in calendar: Calendar) -> NoticeTime? {
    date(local, in: calendar).map { .clock(calendar.dateComponents(clockParts, from: $0)) }
  }

  static func date(_ local: String, in calendar: Calendar) -> Date? {
    let parts = local.split(whereSeparator: { "-T:".contains($0) }).map { Int($0) }
    guard parts.count == 5, !parts.contains(nil) else { return nil }
    var gregorian = Calendar(identifier: .gregorian)
    gregorian.timeZone = calendar.timeZone
    return gregorian.date(
      from: DateComponents(
        year: parts[0], month: parts[1], day: parts[2], hour: parts[3], minute: parts[4]))
  }
}
