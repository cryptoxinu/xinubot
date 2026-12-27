import Foundation
import XinuProtocol

/// Every word that the kit says by itself. What a bot sent never stands here, and none of these can be sent by one.
enum KitWords {
  // MARK: Time

  static var today: String { String(localized: "Today") }
  static var tomorrow: String { String(localized: "Tomorrow") }
  static var yesterday: String { String(localized: "Yesterday") }
  static func wasDue(at time: String) -> String { String(localized: "Was due at \(time)") }
  static func wasDue(on day: String) -> String { String(localized: "Was due: \(day)") }
  static func inMinutes(_ count: Int) -> String {
    count == 1 ? String(localized: "In a minute") : String(localized: "In \(count) minutes")
  }
  static func until(_ time: String) -> String { String(localized: "until \(time)") }
  static func days(_ count: Int) -> String {
    count == 1 ? String(localized: "1 day") : String(localized: "\(count) days")
  }
  /// The unit beside a number of days, where the number stands alone.
  static func dayUnit(_ count: Int) -> String {
    count == 1 ? String(localized: "day") : String(localized: "days")
  }
  static func daysAgo(_ count: Int) -> String {
    count == 1 ? String(localized: "day ago") : String(localized: "days ago")
  }
  static func read(_ time: String) -> String { String(localized: "read \(time)") }
  static func left(_ time: String) -> String { String(localized: "\(time) left") }
  static var nothingKnown: String { String(localized: "not known") }
  static var over: String { String(localized: "Over") }
  static var allDay: String { String(localized: "All day") }
  static var hasEntries: String { String(localized: "Has entries") }
  static func asOf(_ time: String) -> String { String(localized: "as of \(time)") }

  // MARK: Numbers

  static var yes: String { String(localized: "Yes") }
  static var no: String { String(localized: "No") }
  static func of(_ goal: String) -> String { String(localized: "of \(goal)") }
  static var goal: String { String(localized: "Goal") }
  static func change(_ words: String, isDown: Bool) -> String {
    isDown ? String(localized: "Down \(words)") : String(localized: "Up \(words)")
  }

  static var pick: String { String(localized: "Pick") }
  static func and(_ rest: String) -> String { String(localized: "and \(rest)") }
  static var total: String { String(localized: "Total") }
  /// "1 cost not known", and "1 not known" where what is missing has no name.
  static func notKnown(_ count: Int, _ thing: String?) -> String {
    guard let thing else { return String(localized: "\(count) not known") }
    return count == 1
      ? String(localized: "1 \(thing) not known")
      : String(localized: "\(thing) not known for \(count)")
  }
  /// "fees, tax not known".
  static func notKnown(_ things: [String]) -> String {
    String(localized: "\(things.joined(separator: ", ")) not known")
  }
  /// "1 fees not counted": a word stands there in place of a number, so nobody can say that it is not known.
  static func notCounted(_ count: Int, _ thing: String?) -> String {
    guard let thing else { return String(localized: "\(count) not counted") }
    return count == 1
      ? String(localized: "1 \(thing) not counted")
      : String(localized: "\(thing) not counted for \(count)")
  }
  /// "1 not shown: total not known": a filter leaves a row out, and nobody can tell whether it fits.
  static func notShown(_ count: Int, _ thing: String?, isWord: Bool) -> String {
    guard let thing else {
      return count == 1
        ? String(localized: "1 not shown: not known whether it fits")
        : String(localized: "\(count) not shown: not known whether they fit")
    }
    return isWord
      ? String(localized: "\(count) not shown: \(thing) not counted")
      : String(localized: "\(count) not shown: \(thing) not known")
  }
  static var notRanked: String { String(localized: "not ranked") }
  static var noCurrency: String { String(localized: "currency not known") }
  static var next: String { String(localized: "Next") }
  static var again: String { String(localized: "Again") }
  static var right: String { String(localized: "Right") }
  static var wrong: String { String(localized: "Wrong") }
  static func quiz(right: Int, again: Int) -> String {
    again == 0
      ? String(localized: "\(right) right")
      : String(localized: "\(right) right, \(again) to repeat")
  }
  static func place(_ at: Int, of count: Int) -> String { String(localized: "\(at) of \(count)") }
  static func kept(_ count: Int, of all: Int) -> String {
    String(localized: "\(count) of \(all) kept")
  }
  static var broken: String { String(localized: "Not kept") }
  static var holds: String { String(localized: "Kept") }
  static var unchecked: String { String(localized: "Not checked since the move") }
  static var less: String { String(localized: "Less") }
  static var more: String { String(localized: "More") }
  static var theRest: String { String(localized: "Show the rest") }
  static var edit: String { String(localized: "Edit") }
  static var choose: String { String(localized: "Choose") }

  // MARK: Charts

  static func chart(_ kind: ChartBlock.Kind) -> String {
    switch kind {
    case .bars: String(localized: "Bar chart")
    case .area: String(localized: "Area chart")
    case .line, .unknown: String(localized: "Line chart")
    }
  }
  static func course(
    _ name: String, from first: String, _ start: String, to last: String, _ end: String
  ) -> String {
    String(localized: "\(name), from \(first) on \(start) to \(last) on \(end)")
  }
  static var others: String { String(localized: "The others") }
  static func others(_ things: String) -> String { String(localized: "Other \(things)") }

  // MARK: Pictures

  static var picture: String { String(localized: "Picture") }
  static var before: String { String(localized: "Before") }
  static var after: String { String(localized: "After") }
  static func shows(_ share: Int) -> String { String(localized: "\(share)% of it is after") }

  // MARK: Boards, plans, trees and maps

  static var moveUp: String { String(localized: "Move up") }
  static var moveDown: String { String(localized: "Move down") }
  static func swap(with name: String) -> String { String(localized: "Swap with \(name)") }
  /// The owner's own seat, as a bot names it.
  static var you: String { String(localized: "You") }
  static var freeSeat: String { String(localized: "Free seat") }
  static func hidden(_ count: Int) -> String { String(localized: "\(count) more") }
  static var map: String { String(localized: "Map") }
  static var showMap: String { String(localized: "Show map") }

  // MARK: Timers

  static var start: String { String(localized: "Start") }
  static var pause: String { String(localized: "Pause") }
  static var goOn: String { String(localized: "Go on") }
  static var ring: String { String(localized: "Ring when it is over") }
  static var doNotRing: String { String(localized: "Don\u{2019}t ring") }
  static var timer: String { String(localized: "Timer") }
  static var mayNotRing: String {
    String(localized: "It won\u{2019}t ring: notices are off for Xinu Bot on this device.")
  }

  // MARK: States

  static func state(_ state: RowState) -> String {
    switch state {
    case .done: String(localized: "Done")
    case .now: String(localized: "Now")
    case .next, .unknown: String(localized: "Next")
    case .problem: String(localized: "Problem")
    case .need: String(localized: "Needs you")
    case .notChecked: String(localized: "Not checked")
    }
  }
  static var waitingToSend: String { String(localized: "Waiting to send") }
  static var waitingHere: String { String(localized: "Ticked here. Waiting to send") }

  // MARK: Parts that are not there

  static func won(_ name: String) -> String { String(localized: "\(name) won") }
  static func isChecking(_ bot: String) -> String { String(localized: "\(bot) is checking it.") }

  static var notYet: String { String(localized: "This can\u{2019}t be shown here yet.") }
  static var nothingFits: String { String(localized: "Nothing fits this choice.") }
  static var nothingThatDay: String { String(localized: "Nothing on this day.") }
  static var nothingYet: String { String(localized: "Nothing here yet") }
  static func isWorking(_ bot: String) -> String { String(localized: "\(bot) is working on it") }
  static var cannotReach: String { String(localized: "Can\u{2019}t reach your Mac.") }
  static var notRefreshed: String { String(localized: "Not refreshed since.") }
  static var notUpdated: String { String(localized: "Not updated") }

  // MARK: What is always said

  static var paper: String {
    String(
      localized: "Play money: nothing was bought. Past and paper results. Not a forecast.")
  }
  static var notChecked: String { String(localized: "Not everything was checked.") }
  static var untrusted: String {
    String(localized: "Made from what a page or a message said. Nobody checked it.")
  }
}
