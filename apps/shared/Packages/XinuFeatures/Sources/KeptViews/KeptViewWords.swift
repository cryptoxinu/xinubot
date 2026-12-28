import Foundation
import XinuCards
import XinuKit
import XinuProtocol

/// What the app says about the views that the owner keeps.
enum KeptViewWords {
  static func kept(_ bot: String) -> String { "Kept. It is on the page of \(bot)." }
  static func renamed(_ name: String) -> String { "Now called “\(name)”." }
  static func removed(_ name: String) -> String {
    "“\(name)” is removed. You can bring it back for 30 days."
  }
  static func back(_ name: String) -> String { "“\(name)” is back." }
  static let simpler = "Made simpler. The rest is one tap away."
  static func broughtBack(_ rev: Int) -> String { "Version \(rev) is back." }

  static func placed(
    _ name: String, _ spot: KeptViewsModel.Spot, _ on: Bool, _ bot: String
  ) -> String {
    switch (spot, on) {
    case (.pin, true): "“\(name)” stands over your talks with \(bot)."
    case (.pin, false): "“\(name)” stands over the talks no more."
    case (.home, true): "“\(name)” is on Home."
    case (.home, false): "“\(name)” is not on Home any more."
    case (.widget, true): "“\(name)” can stand in a widget now."
    case (.widget, false): "“\(name)” leaves the widgets."
    }
  }

  /// Why one was not kept, named or put there. Nil: the daemon says only that something changed.
  static func refusal(_ body: ErrorBody) -> String? {
    guard let details = body.details else { return nil }
    if case .integer(let most)? = details["most"],
      case .object(let first)? = details["first"], case .string(let name)? = first["name"]
    {
      return "There is room for \(most). Take “\(name)” away first."
    }
    if case .string(let name)? = details["name"] {
      return "Another one is called “\(name)” already."
    }
    if details["rev"] != nil { return "It is like that already." }
    return nil
  }

  static func changed(_ view: KeptView, now: Date) -> String {
    "Changed \(Words.at(Date(millis: view.changedAt), now: now))"
  }

  static let versions = "Earlier versions"
  static let versionsNote =
    "A version changes how things are shown. What you entered is the same in all of them."
  static let firstVersion = "How it was made"

  static func version(_ rev: Int) -> String { "Version \(rev)" }
  static func by(_ by: ViewRevision.By, bot: String) -> String? {
    switch by {
    case .owner: "You"
    case .bot: bot
    case .code, .unknown: nil
    }
  }
}
