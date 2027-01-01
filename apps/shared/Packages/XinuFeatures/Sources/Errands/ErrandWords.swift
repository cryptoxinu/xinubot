import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// What the app says of a form that a bot fills in: on its card, on the sheet that is signed and in the list of what
/// waits.
enum ErrandWords {
  static func site(_ origin: String) -> String { URL(string: origin)?.host() ?? origin }

  static func question(_ errand: ErrandCard) -> String {
    switch errand.step {
    case .proposed: "Open this form?"
    case .sheet: errand.offer == nil ? "The form needs something from you" : "Read what goes in"
    case .more: "The form asks for more"
    case .class: "What does this button do?"
    case .working: "Filling in the form"
    case .preview: "Ready to send"
    case .puzzle: "The form ends with a check that only you can do"
    case .signIn: "The site wants you to sign in"
    case .view, .handedOver: "The rest is yours"
    case .accepted: "Sent"
    case .unconfirmed: "Nobody knows whether it was sent"
    case .refused: "The site did not take it"
    case .interrupted: "Stopped before the end"
    case .closed: "Closed. Nothing more is sent"
    case .unknown: "A form"
    }
  }

  static func symbol(_ step: ErrandStep) -> String {
    switch step {
    case .accepted: "checkmark"
    case .unconfirmed, .refused, .interrupted: "exclamationmark.triangle"
    case .class: "questionmark"
    default: "doc.text"
    }
  }

  static func asks(_ errand: VerifiedErrand) -> String {
    if errand.writes { return "Write in this support chat as you?" }
    return errand.sends ? "Fill in this form and send it?" : "Fill in this form?"
  }
  static func act(_ errand: VerifiedErrand) -> String {
    if errand.writes { return "Let it write there" }
    return errand.sends ? "Fill in and send" : "Fill in"
  }
  /// What the system shows while it looks at the face.
  static func prompt(_ errand: VerifiedErrand) -> String {
    if errand.writes { return "Write in this support chat as you" }
    return errand.sends ? "Fill in this form and send it" : "Fill in this form"
  }

  // MARK: Where a line comes from

  static func source(_ source: ErrandSource) -> String {
    switch source {
    case .answer(let answer): "Your answer on “\(answer.topic)”"
    case .figure(let figure): "Your figure “\(figure.metric)”, in \(figure.unit), \(figure.period)"
    case .file(let file):
      "The file “\(file.name)”, \(Int64(file.bytes).formatted(.byteCount(style: .file)))"
    case .owner: "Your own words"
    case .draft: "Written by your bot. Your signature makes these words yours"
    case .terms: "You agree to this with your signature"
    case .newPassword:
      "Made on your Mac when the form is filled in, after you sign. From then on it is in your vault"
    case .option(let option):
      option.bot == true ? "Your bot chose this one of the page" : "One of the choices of the page"
    case .default: "It stood there already"
    case .blank: "Stays empty"
    case .known: "From answers you approved"
    case .unknown(let kind, _): "Unknown to this app: \(kind)"
    }
  }

  static func shown(_ line: ErrandLine) -> String {
    if case .blank = line.source { return "Nothing" }
    return line.shown
  }

  // MARK: What else is signed

  static let reaches =
    "What is typed can reach the site at once, and a page that is sent on may be kept there even if the form is never finished."

  static func scripts(_ scripts: ErrandScripts) -> String? {
    guard !scripts.origins.isEmpty else { return nil }
    let named = scripts.origins.joined(separator: ", ")
    let more = scripts.count - scripts.origins.count
    return more > 0
      ? "Programs of \(named) and \(more) more run on this page too"
      : "Programs of \(named) run on this page too"
  }

  static func later(_ later: ErrandLater) -> [String] {
    var all: [String] = []
    if later.pages > 0 {
      all.append(
        later.pages == 1
          ? "1 more page may follow. You are asked once if it holds something new."
          : "Up to \(later.pages) more pages may follow. You are asked once for each that holds something new."
      )
    }
    if later.known {
      all.append(
        "A field that shows up later is filled only with an answer you approved for that question.")
    }
    if !later.files.isEmpty {
      all.append(
        "These files may go in there: \(later.files.map(\.name).joined(separator: ", ")).")
    }
    return all
  }

  static func sending(_ errand: VerifiedErrand) -> String {
    if errand.writes {
      return
        "Your bot words the messages while the chat goes on, and they go out in your name. It asks you before it says something you have not told it, or agrees to something you did not ask for. Only you answer who is writing."
    }
    if errand.sends {
      return
        "The form is sent once. If the button places an order, pays or signs, you’ll be asked first."
    }
    if errand.record.obligation == .payment {
      return "You’ll see the button and the price the page shows before you decide whether to send."
    }
    if errand.record.releases.submit {
      return
        "You are asked once more before it is sent, for the page does not say what sending costs."
    }
    return "It is not sent. You are asked once more before that."
  }

  /// What the page says of money, as it stands there. Not all of it fits, and that is said.
  static func money(_ money: ErrandMoney) -> String {
    let more = money.count - money.said.count
    let lines = money.said.map { "“\($0)”" }
    return (more > 0 ? lines + ["and \(more) more lines about money"] : lines)
      .joined(separator: "\n")
  }

  /// The one button of each page that is pressed: its word, where it sends the page and what it adds.
  static func pressed(_ carries: ErrandCarries) -> String? {
    guard let buttons = carries.buttons, !buttons.isEmpty else { return nil }
    return buttons.map { button in
      let place = buttons.count == 1 ? "" : "Page \(button.page): "
      let to = button.to.map { ", to \($0)" } ?? ""
      let sends = button.sends.map { ", adding \($0)" } ?? ""
      return "\(place)“\(button.label)”\(to)\(sends)"
    }
    .joined(separator: "\n")
  }

  /// What leaves with the form though nobody sees it on the page.
  static func along(_ carries: ErrandCarries) -> String? {
    carries.names.isEmpty
      ? nil : "The page adds these by itself: \(carries.names.joined(separator: ", "))"
  }

  static func obligation(_ obligation: ErrandObligation) -> String? {
    switch obligation {
    case .none: nil
    case .payment: "This form asks for money. Sending it needs your approval."
    case .unknown: "Nobody can say whether sending this form costs you something."
    }
  }

  static func limit(_ limit: ErrandLimit, now: Date) -> String {
    "At most \(MandateWords.money(limit.microUsd)), until \(Words.moment(Date(millis: limit.until), now: now))"
  }

  static func change(_ change: ErrandChange) -> String {
    if let from = change.from {
      return change.to.isEmpty
        ? "\(change.what): no longer “\(from)”" : "\(change.what): “\(from)” is now “\(change.to)”"
    }
    return "\(change.what): “\(change.to)”"
  }

  // MARK: What was done before

  static func earlier(_ earlier: ErrandEarlier, now: Date) -> String {
    let when = Words.moment(Date(millis: earlier.at), now: now)
    return switch earlier.state {
    case .accepted: "You sent this form \(when)."
    case .unconfirmed where earlier.resolved == true: "You sent this form \(when)."
    case .unconfirmed where earlier.resolved == false: "This form was not sent \(when)."
    case .unconfirmed: "This form was pressed \(when), and nobody knows whether it was sent."
    case .refusedBySite: "The site did not take this form \(when)."
    case .running, .pressed: "This form is being filled in elsewhere since \(when)."
    default: "This form was begun \(when)."
    }
  }

  static func done(_ releases: [ErrandRelease]) -> String? {
    let sent = releases.filter { $0.state == .done }
    let count = { (kind: ErrandRelease.Kind) in sent.count { $0.kind == kind } }
    let parts = [
      count(.file) == 0
        ? nil : count(.file) == 1 ? "1 file attached" : "\(count(.file)) files attached",
      count(.step) == 0
        ? nil : count(.step) == 1 ? "1 page sent on" : "\(count(.step)) pages sent on",
      count(.final) == 0 ? nil : "the last button pressed",
    ].compactMap(\.self)
    if !parts.isEmpty { return parts.joined(separator: ", ").firstUp }
    return sent.isEmpty ? nil : "Some lines were typed"
  }

  /// What was on its way when nobody could look any more. It is never counted as done.
  static func unsure(_ releases: [ErrandRelease]) -> String? {
    let kinds = Set(releases.filter { $0.state.isUnknown }.map(\.kind))
    if kinds.contains(.final) { return "Nobody knows whether the last button sent the form" }
    if kinds.contains(.step) { return "Nobody knows whether a page was sent on" }
    if kinds.contains(.file) { return "Nobody knows whether a file reached the site" }
    return nil
  }
}

extension ErrandRelease.State {
  /// The Mac says so by this very word, and one that this app does not know proves no more.
  fileprivate var isUnknown: Bool { if case .unknown = self { true } else { false } }
}

extension String {
  fileprivate var firstUp: String { prefix(1).uppercased() + dropFirst() }
}
