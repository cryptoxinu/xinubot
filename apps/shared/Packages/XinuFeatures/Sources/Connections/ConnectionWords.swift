import Foundation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuVerify

/// What the page "Connections" says. Each sentence stands in the table of lane L36, and none of them holds a code, an
/// address of a page or the name of a file.
enum ConnectionWords {
  // MARK: Before a connection

  static func reads(_ can: ConnectionCan) -> String {
    can.asks.isEmpty
      ? "Xinu Bot will \(list(can.reads))."
      : "Xinu Bot will \(list(can.reads)). It asks you before it does any of this: \(list(can.asks))."
  }

  static let asksFirst = "It asks you before it sends or changes anything."

  static func suite(_ parts: [String]) -> String {
    "Xinu Bot will read your \(list(parts)). \(asksFirst)"
  }

  static func setup(_ service: ServiceView) -> String? {
    guard service.setup == .once, let minutes = service.minutes, let place = service.place else {
      return nil
    }
    return
      "\(service.name) needs about \(minutes) minutes of set-up once, in \(place). After that, connecting is one sign-in."
  }

  static func lasts(_ service: ServiceView) -> String? {
    service.signInLasts.map {
      "\(service.name) asks you to sign in again about every \($0) days."
    }
  }

  static func connect(to space: Slug) -> String { "Connect to \(Words.space(space))" }

  // MARK: Set-up

  static func step(_ n: Int, _ m: Int, _ say: String) -> String { "Step \(n) of \(m). \(say)" }
  static let administrator = "Your administrator has to allow this. Send them this request."

  // MARK: Parts

  static func notAllowed(_ s: String, _ part: String) -> String {
    "\(s) did not allow \(small(part)). The rest works."
  }
  static func notAllowedNow(_ s: String, _ part: String) -> String {
    "\(s) did not allow \(small(part)) this time. Nothing was changed."
  }
  static func unknown(_ s: String, _ part: String) -> String {
    "Xinu Bot could not tell whether \(s) allows \(small(part)). \(part) stays off."
  }
  static func more(_ s: String, _ part: String) -> String { "\(s) can do \(small(part)) too." }
  static func partRemoved(_ s: String, _ part: String) -> String {
    "\(part) removed. \(s) still lists that access until you remove the whole connection."
  }

  // MARK: Choices

  static func looksLike(_ a: String, _ space: Slug) -> String {
    "\(a) looks like a \(small(Words.space(space))) account. Where should it go?"
  }
  static func taken(_ a: String, in old: Slug, _ new: Slug) -> String {
    "\(a) is already connected in \(Words.space(old)). Moving it to \(Words.space(new)) ends that connection and what its bots may do."
  }
  static func another(_ b: String, _ a: String) -> String {
    "That was \(b). This connection is \(a), and it stays as it is."
  }
  static func chooseOn(_ device: String) -> String { "Choose on your \(device)." }

  // MARK: How it is

  static let notFinished = "Not finished. Nothing is connected yet."
  static let unreadable =
    "What your Mac wants you to sign does not match its own description. Nothing was signed."
  static func noTools(_ s: String) -> String { "\(s) has no tools that a bot could use." }
  static let toolsWait = "Its new tools stay off until you have looked at them."
  static let tooLong = "That took too long, so Xinu Bot did not use it."
  static let notHeard =
    "Your bot’s computer did not answer. Xinu Bot cannot tell yet whether this worked."
  static let onYourMac = "Finish this one on your Mac."
  static func finishedOn(_ device: String) -> String { "Finished on your \(device)." }
  static func resuming(_ s: String) -> String { "Resuming lets Xinu Bot read \(s) again." }
  static func removing(_ s: String) -> String { "Removing. Ending access at \(s)." }
  static func ahead(_ s: String, _ day: String) -> String {
    "\(s) will ask you to sign in again on \(day). Do it now to avoid a gap."
  }
  static func connected(_ a: String, _ item: String) -> String {
    item.isEmpty ? "Connected. \(a)." : "Connected. \(a). Latest: \(item)."
  }

  /// What the sentence of a reason is about.
  struct About {
    var service: String
    var account = ""
    /// The space that holds the account already, when it is another one than was asked for.
    var space: Slug?
    /// What a bot wanted to do, in the words of its service.
    var ask: String?
    var since: String?
    var hasEntries = false
    /// A key from before goes on working.
    var keeps = false
  }

  /// Why a connection does not work, or did not come to be.
  static func reason(_ reason: String, _ x: About) -> String {
    let s = x.service
    return switch reason {
    case "expired": "\(s) signed Xinu Bot out. Sign in to carry on."
    case "revoked": "Access to \(s) was removed at \(s). Sign in to connect again."
    case "denied_by_owner": "You cancelled. Nothing was changed."
    case "more_access_needed":
      x.ask.map { "\(s) needs one more permission for this: \($0)." }
        ?? "\(s) needs one more permission for this."
    case "admin_must_approve":
      "Your organisation has to allow Xinu Bot first. Waiting for your administrator."
    case "already_connected":
      x.space.map { "\(x.account) is already connected in \(Words.space($0))." }
        ?? "\(x.account) is already connected here."
    case "setup_incomplete":
      x.account.isEmpty
        ? "This account needs its own set-up at \(s), once."
        : "\(s) only accepts that setup for \(x.account). This account needs its own, once."
    case "client_not_accepted": "\(s) did not accept Xinu Bot. Nothing was connected."
    case "not_supported": "\(s) cannot be connected from here yet."
    case "issuer_changed":
      "\(s) changed where it signs people in. Xinu Bot stopped until you have looked."
    case "server_unreachable":
      x.since.map { "\(s) has not answered since \($0). Xinu Bot keeps trying." }
        ?? "\(s) does not answer. Xinu Bot keeps trying."
    case "key_missing": "\(s) needs a key."
    case "key_rejected":
      (x.hasEntries ? "\(s) did not accept these." : "\(s) did not accept that key.")
        + (x.keeps ? " The old one stays in use." : "")
    case "restore_not_proven": "Finish the backup step first. Then connect your accounts."
    case "drill_overdue": "Test your backup once by restoring it, then add more accounts."
    case "host_permission": "Click Grant once in Xinu Host, at the Mac."
    case "access_unknown": "Xinu Bot could not tell what \(s) allows."
    default: "\(s) needs a new sign-in."
    }
  }

  // MARK: Pieces

  static func list(_ words: [String]) -> String {
    words.map(small).formatted(.list(type: .and).locale(Locale(identifier: "en")))
  }

  /// Inside a sentence: "read and search mail". A word that is written large as a whole stays so.
  static func small(_ words: String) -> String {
    let first = words.prefix { !$0.isWhitespace }
    guard first.dropFirst().allSatisfy(\.isLowercase) else { return words }
    return words.prefix(1).lowercased() + words.dropFirst()
  }

  static func group(_ id: String) -> String {
    switch id {
    case "suite": "Mail, calendar and more"
    case "mail": "Mail"
    case "calendar": "Calendar"
    case "chat": "Chat"
    case "models": "Models"
    case "home": "Home"
    default: "More"
    }
  }
}

extension ConnectionWords {
  /// The sentence of the card that says a connection is lost, or will be soon.
  static func card(_ card: SignInCard, _ name: String) -> String {
    card.ahead.map { ahead(name, day(Date(millis: $0))) }
      ?? reason(card.reason, About(service: name))
  }

  static func day(_ date: Date) -> String {
    date.formatted(.dateTime.weekday(.wide).day().month(.wide))
  }

  /// What stands on the one button that helps, on the row and on the card.
  static func repair(_ reason: String?) -> LocalizedStringResource {
    switch reason {
    case "issuer_changed": "Review"
    case "server_unreachable": "Try now"
    case "key_missing", "key_rejected": "Paste key"
    case "more_access_needed": "Allow"
    case "admin_must_approve": "Look"
    case "setup_incomplete": "Start setup"
    default: "Sign in"
    }
  }
}
