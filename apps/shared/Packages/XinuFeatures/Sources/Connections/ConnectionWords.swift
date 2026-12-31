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

  /// The same two sentences before a connection and on one that works, which already does what they say.
  static func reads(_ can: ConnectionCan, works: Bool = false) -> String {
    let reads =
      can.reads.isEmpty ? nil : "Xinu Bot \(works ? "reads" : "will read") \(things(can.reads))."
    return [reads, asksFirst(can.asks)].compactMap(\.self).joined(separator: " ")
  }

  static func asksFirst(_ asks: [String]) -> String? {
    asks.isEmpty ? nil : "It asks you before it \(list(asks, .or))."
  }

  /// "your mail, calendar and files": the word that they share is said once.
  static func things(_ reads: [String]) -> String {
    let your = "your "
    guard reads.allSatisfy({ $0.hasPrefix(your) }) else { return list(reads) }
    return your + list(reads.map { String($0.dropFirst(your.count)) })
  }

  /// Under its name in the list: what it reads. All else that there is to know stands on its page, before the first tap.
  /// Of one that cannot be added the list says why.
  static func line(_ service: ServiceView) -> String? {
    let reads =
      service.parts.map { list($0.map(\.name)) }
      ?? service.can.flatMap { $0.reads.isEmpty ? nil : things($0.reads) }
    let words = service.available ? reads ?? service.note : service.note ?? reads
    return words.map { $0.prefix(1).uppercased() + $0.dropFirst() }
  }

  static func setup(_ service: ServiceView) -> String? {
    if service.signIn == .macPermission {
      let open = "Keep Xinu Bot open on the Mac where you use Notes."
      guard service.setup == .once, let minutes = service.minutes, let place = service.place else {
        return open
      }
      let duration = minutes == 1 ? "1 minute" : "\(minutes) minutes"
      return "\(place) needs about \(duration) for setup. \(open)"
    }
    guard service.setup == .once, let minutes = service.minutes, let place = service.place else {
      return nil
    }
    let first = "\(service.name) needs about \(minutes) minutes of set-up once, in \(place)."
    return service.signIn == .key ? first : "\(first) After that, connecting is one sign-in."
  }

  static func lasts(_ service: ServiceView) -> String? {
    service.signInLasts.map {
      "\(service.name) asks you to sign in again about every \($0) days."
    }
  }

  static func connect(to space: Slug) -> String { "Connect for \(Words.space(space))" }
  static let notOffered = "Your bot’s computer has no such service to connect any more."
  static let notConnected = "This connection is no longer there."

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

  // MARK: Removal

  /// Before the yes. `stays`: the daemon says that the access is not ended at the service, and where the owner ends it.
  static func removal(_ s: String, _ label: String?, stays: String? = nil) -> String {
    let lost = "Your bots lose \(label ?? s) at once"
    let end = stays.map { "\(lost). \($0)" } ?? "\(lost), and Xinu Bot ends its access at \(s)."
    return "\(end) What they have read stays."
  }

  // MARK: What was read

  static func leftBehind(_ s: String, _ part: String? = nil) -> String {
    let read = "What your bots read at \(s) is still here: in talks, notes and memory."
    return part.map { "\(partRemoved(s, $0)) \(read)" } ?? read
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

  static func notAvailable(_ s: String) -> String {
    "\(s) is not available right now. Nothing was changed."
  }
  static let checkedLongAgo = "Checked a while ago. Please look at each tool."
  static let notFinished = "Not finished. Nothing is connected yet."
  static let unreadable =
    "What your Mac wants you to sign does not match its own description. Nothing was signed."
  static func noTools(_ s: String) -> String { "\(s) has no tools that a bot could use." }
  static let toolsWait = "Its new tools stay off until you have looked at them."
  static let tooLong = "That took too long, so Xinu Bot did not use it."
  static let notHeard =
    "Your bot’s computer did not answer. Xinu Bot cannot tell yet whether this worked."
  static let unanswered = "The sign-in was not finished."
  static func noWayBack(_ s: String) -> String {
    "Another app on this \(Compat.deviceWord) is in the way of the answer from \(s). Close your other apps, then try again."
  }
  /// What works, by name: "Mail and calendar work."
  static func works(_ s: String, _ parts: [ConnectionPart]?) -> String {
    let on = (parts ?? []).filter { $0.words == "working" }.map(\.name)
    guard !on.isEmpty else { return "\(s) works." }
    let words = list(on)
    let areMany = on.count > 1 || words.hasSuffix("s")
    return "\(words.prefix(1).uppercased())\(words.dropFirst()) \(areMany ? "work" : "works")."
  }
  static func finishedOn(_ device: String) -> String { "Finished on your \(device)." }
  static func resuming(_ s: String) -> String { "Resuming lets Xinu Bot read \(s) again." }
  static func removing(_ s: String) -> String { "Removing. Ending access at \(s)." }
  static func ahead(_ s: String, _ day: String) -> String {
    "\(s) will ask you to sign in again on \(day). Do it now to avoid a gap."
  }
  /// Said before the first tap, whenever there is more to it than a sign-in. Where no sign-in follows the set-up, the
  /// note says by itself how long it takes.
  static func before(_ service: ServiceView) -> [String] {
    let saysItself = service.signIn == .key && service.note != nil
    return [saysItself ? nil : setup(service)].compactMap(\.self)
      + (service.note.map(paragraphs) ?? []) + [lasts(service)].compactMap(\.self)
  }
  /// A long note is read two sentences at a time.
  static func paragraphs(_ note: String) -> [String] {
    let sentences = note.components(separatedBy: ". ")
    guard sentences.count > 4 else { return [note] }
    return stride(from: 0, to: sentences.count, by: 2).map {
      let end = min($0 + 2, sentences.count)
      return sentences[$0..<end].joined(separator: ". ") + (end < sentences.count ? "." : "")
    }
  }
  static func connected(_ a: String, _ item: String, of service: ServiceView? = nil) -> String {
    guard !item.isEmpty else { return "Connected. \(a)." }
    let latest = latest(item, of: service)
    return "Connected. \(a). \(latest)\(latest.hasSuffix(".") ? "" : ".")"
  }
  /// A bot at Telegram sees nothing that was there before it, so what it says instead stands alone.
  static func latest(_ item: String, of service: ServiceView?) -> String {
    service?.id == "telegram" ? item : "Latest: \(item)"
  }

  /// What the sentence of a reason is about.
  struct About {
    var service: String
    var account = ""
    /// The space that holds the account already, when it is another one than was asked for.
    var space: Slug?
    /// What a bot wanted to do, in the words of its service: "sends mail".
    var ask: String?
    var since: String?
    var hasEntries = false
    /// The labels of the values that a service asks for: "App password".
    var wants: [String] = []
    /// A key from before goes on working.
    var keeps = false
    /// It never worked, so nobody tries it again but the owner.
    var isNew = false
    /// An app on the owner's Mac, which macOS lets Xinu Bot into.
    var isOnMac = false
    /// The host to which an address leads.
    var leadsTo: String?
  }

  /// Why a connection does not work, or did not come to be.
  static func reason(_ reason: String, _ x: About) -> String {
    let s = x.service
    return switch reason {
    case "expired": "\(s) signed Xinu Bot out. Sign in to carry on."
    case "revoked": "Access to \(s) was removed at \(s). Sign in to connect again."
    case "denied_by_owner": "You cancelled. Nothing was changed."
    case "more_access_needed":
      x.ask.map { "\(s) needs one more permission before Xinu Bot \($0)." }
        ?? "\(s) needs one more permission for this."
    case "admin_must_approve":
      "Your organisation has to allow Xinu Bot first. Waiting for your administrator."
    case "already_connected":
      x.space.map { "\(x.account) is already connected in \(Words.space($0))." }
        ?? "\(x.account) is already connected here."
    case "setup_incomplete" where x.isOnMac:
      "\(s) may have moved to another Mac, or an account or folder is missing. Check your choices again."
    case "setup_incomplete":
      x.account.isEmpty
        ? "This account needs its own set-up at \(s), once."
        : "\(s) only accepts that setup for \(x.account). This account needs its own, once."
    case "client_not_accepted": "\(s) did not accept Xinu Bot. Nothing was connected."
    case "not_supported": "\(s) cannot be connected from here yet."
    case "not_available": notAvailable(s)
    // Nothing of the owner went there, so there is nothing that could be looked at either.
    case "issuer_changed" where x.isNew: notAvailable(s)
    case "issuer_changed":
      "\(s) changed where it signs people in. Xinu Bot stopped until you have looked."
    case "server_unreachable" where x.isOnMac:
      "\(s) could not be reached on your Mac. Wake it, open Xinu Bot there, and try again."
    case "server_unreachable" where x.isNew: "\(s) does not answer. Try it again later."
    case "server_unreachable":
      x.since.map { "\(s) has not answered since \($0). Xinu Bot keeps trying." }
        ?? "\(s) does not answer. Xinu Bot keeps trying."
    case "turned_away" where x.isNew: "\(s) lets nobody in for now. Try it again later."
    case "turned_away":
      x.since.map { "\(s) has let nobody in since \($0). Xinu Bot keeps trying." }
        ?? "\(s) lets nobody in for now. Xinu Bot keeps trying."
    case "key_missing": x.wants.isEmpty ? "\(s) needs a key." : "\(s) needs your \(list(x.wants))."
    case "key_rejected":
      (x.hasEntries ? "\(s) did not accept these." : "\(s) did not accept that key.")
        + (x.keeps ? " The old one stays in use." : "")
    case "restore_not_proven": "Finish the backup step first. Then connect your accounts."
    case "drill_overdue":
      "Test your backup once, then add more accounts. Nothing on your Mac is replaced by the test."
    case "host_permission" where x.isOnMac:
      "macOS does not let Xinu Bot into \(s). On that Mac open System Settings, Privacy & Security, Automation, and turn on \(s) under Xinu Bot."
    case "host_permission": "Click Grant once in Xinu Host, at the Mac."
    case "access_unknown": "Xinu Bot could not tell what \(s) allows."
    case "no_server": "There is no MCP server at this address. Look at the address again."
    case "moved":
      "This address leads to \(x.leadsTo ?? "another one"). Add that one if you trust it."
    case "bad_answer": "\(s) answers in a way that Xinu Bot cannot read."
    case "interrupted":
      "Xinu Bot stopped while it was connecting \(s), so it did not try again by itself."
    case "folder_closed":
      "\(s) needs a folder that is not open to it. If you took it back or shared it again, remove \(s) and add it again. If not, try again."
    case "files_changed":
      "The files of \(s) on your Mac are not those that you signed, so it is off. Remove it and add it again."
    default: "\(s) needs a new sign-in."
    }
  }

  // MARK: Pieces

  static func list(
    _ words: [String], _ type: ListFormatStyle<StringStyle, [String]>.ListType = .and
  ) -> String {
    words.map(small).formatted(.list(type: type).locale(Locale(identifier: "en")))
  }

  /// Inside a sentence: "read and search mail". A word that is written large as a whole stays so.
  static func small(_ words: String) -> String {
    let first = words.prefix { !$0.isWhitespace }
    guard first.dropFirst().allSatisfy(\.isLowercase) else { return words }
    return words.prefix(1).lowercased() + words.dropFirst()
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

  /// Why a server that the owner has added never worked.
  static let ofServers: Set<String> = [
    "server_unreachable", "no_server", "moved", "bad_answer", "interrupted", "folder_closed",
    "files_changed", "turned_away",
  ]

  /// What stands on the one button that helps, on the row and on the card.
  static func repair(_ reason: String?) -> LocalizedStringResource {
    switch reason {
    case "issuer_changed": "Review"
    case "server_unreachable", "turned_away", "bad_answer", "interrupted", "folder_closed":
      "Try now"
    case "no_server", "moved", "files_changed": "Look"
    case "key_missing", "key_rejected": "Paste key"
    case "more_access_needed": "Allow"
    case "admin_must_approve": "Look"
    case "setup_incomplete": "Start setup"
    default: "Sign in"
    }
  }
}
