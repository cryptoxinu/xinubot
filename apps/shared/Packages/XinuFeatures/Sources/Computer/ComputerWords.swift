import Foundation
import XinuCards
import XinuCompat
import XinuProtocol

/// What the pages of a computer say.
enum ComputerWords {
  static func reason(_ bot: String?, _ scope: OwnerTakeover.Scope) -> String {
    if scope == .challenge { return "Solve the check on this page" }
    return bot.map { "Take over the computer of \($0)" } ?? "Take over this computer"
  }

  /// `https://www.shop.example` is `www.shop.example` here. The place comes from the browser and not from the picture.
  static func site(_ origin: String?) -> String? {
    guard let origin, !origin.isEmpty else { return nil }
    return URL(string: origin)?.host() ?? origin
  }

  static func starting(_ within: Int?) -> String {
    guard let within, within >= 1000 else { return "One moment." }
    let seconds = Int((Double(within) / 1000).rounded(.up))
    return seconds < 90 ? "Up to \(seconds) seconds." : "Up to \((seconds + 59) / 60) minutes."
  }

  static func why(_ reason: ErrorCode?) -> String {
    reason.map(Words.refusal) ?? "It cannot be started right now."
  }

  static func holder(_ device: String?) -> String {
    device.map { "Taken over on \($0)." } ?? "Taken over on another device."
  }

  static func left(_ why: [LookReason]) -> [String] {
    var said: [String] = []
    for reason in why {
      let words =
        switch reason {
        case .filledField: "A field that you filled in"
        case .passwordField: "A password in a field"
        case .ownerTab: "A page that you opened"
        case .unknown: "Something that you left there"
        }
      if !said.contains(words) { said.append(words) }
    }
    return said
  }

  /// One line under the name of a computer in the list.
  static func state(_ info: ComputerInfo, bot: String?) -> String {
    if info.control.holder == .owner { return "You have taken over" }
    if info.control.waits == true { return "Waits for you to give it back" }
    switch info.state {
    case .asleep: return "Asleep"
    case .starting: return "Starting"
    case .unavailable: return why(info.reason)
    default: break
    }
    guard info.work != nil else { return "Nothing to do right now" }
    let who = bot ?? "A bot"
    return info.work?.task.map { "\(who): \($0)" } ?? "\(who) is at work"
  }
}
