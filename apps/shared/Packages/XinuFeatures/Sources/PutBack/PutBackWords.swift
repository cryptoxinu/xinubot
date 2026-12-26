import Foundation
import XinuCards
import XinuCompat
import XinuProtocol

/// What the app says after the Mac came back from a backup. The page has no word of its own that is not here.
enum PutBackWords {
  struct Row: Equatable, Identifiable {
    let id: String
    let title: String
    var line: String?
    /// In place of that of its group.
    var symbol: String?
  }

  static let goOn = "Go on"
  static let first = "Look at this first"
  static let signIn = "Sign in again"
  static let grants = "Permissions that wait for you"
  static let automations = "Automations that wait for you"
  static let settings = "Settings that wait for you"
  static let unchecked = "Could not be checked"
  static let uncheckedNote =
    "Your Mac cannot confirm that this was removed, so it changed nothing. If it was you, remove it again."

  static func title(_ kind: RestoreView.Kind) -> String {
    kind == .rollback ? "Xinu Bot is back at the version before" : "Your Mac is back from a backup"
  }

  static func asItWas(_ setAt: Millis, now: Date) -> String {
    "Everything is as it was \(Words.at(Date(millis: setAt), now: now))."
  }

  /// The way back of an update loses nothing: what came after lies aside.
  static func after(_ kind: RestoreView.Kind, lost: Int?) -> String {
    kind == .rollback
      ? "What came after that was put aside on your Mac. “Update” says how much it is." : gap(lost)
  }

  /// `lost`: how many entries of the log this device had seen that are not there any more. Nil when it cannot tell.
  static func gap(_ lost: Int?) -> String {
    switch lost {
    case nil: "What came after that is gone. This \(Compat.deviceWord) cannot tell how much it was."
    case 0: "This \(Compat.deviceWord) had seen nothing that came after that."
    case 1: "1 entry of the log came after that and is gone."
    case let lost?: "\(lost) entries of the log came after that and are gone."
    }
  }

  /// What was under way when the backup was made can have gone out before that: see `firstRows`.
  static let waits = "Your bots do nothing until you go on. Putting it back sent nothing."

  /// What the card on "You" says.
  static func cardTitle(_ kind: RestoreView.Kind) -> String {
    kind == .rollback ? "Back at the version before" : "Back from a backup"
  }
  static func card(_ restore: RestoreView) -> String {
    if restore.paused { return "Your bots wait for you" }
    return restore.left == 1 ? "1 thing waits" : "\(restore.left) things wait"
  }

  // MARK: What the owner has to know before they go on

  static func firstRows(_ restore: RestoreView) -> [Row] {
    var rows: [Row] = []
    let (sends, files) = (restore.unconfirmed, restore.lost)
    if sends > 0 {
      rows.append(
        Row(
          id: "unconfirmed",
          title: sends == 1 ? "1 message may have gone out" : "\(sends) messages may have gone out",
          line: "Look before you send \(sends == 1 ? "it" : "them") again", symbol: "envelope"))
    }
    if files > 0 {
      rows.append(
        Row(
          id: "lost",
          title: files == 1 ? "1 file did not come back" : "\(files) files did not come back",
          line:
            "The backup did not have \(files == 1 ? "it" : "them") or could not open \(files == 1 ? "it" : "them")",
          symbol: "doc"))
    }
    return rows
  }

  // MARK: What could not be checked

  static func uncheckedRows(_ all: [ClientEntry], now: Date) -> [Row] {
    all.map { entry in
      let made = madeAt(entry.id).map { Words.at($0, now: now) }
      return switch entry.kind {
      case .purge:
        Row(id: entry.id, title: "Something you deleted", line: made.map { "Deleted \($0)" })
      case .device:
        Row(id: entry.id, title: "A device you removed", line: made.map { "Added \($0)" })
      case .key: Row(id: entry.id, title: "A key of a device that no longer counts")
      }
    }
  }

  /// The first ten letters of an id after its kind are the time at which it was made.
  static func madeAt(_ id: String) -> Date? {
    let letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    let own = id.split(separator: "_").last ?? ""
    guard own.count == 26 else { return nil }
    var millis: Int64 = 0
    for letter in own.prefix(10) {
      guard let at = letters.firstIndex(of: letter) else { return nil }
      millis = millis * 32 + Int64(letters.distance(from: letters.startIndex, to: at))
    }
    return Date(timeIntervalSince1970: Double(millis) / 1000)
  }

  // MARK: What waits

  static func accountRows(_ all: [WaitingSignIn]) -> [Row] {
    all.map { Row(id: $0.id, title: $0.name, line: $0.line) }
  }

  static func grantRows(_ all: [GrantBody]) -> [Row] {
    all.map {
      let place = GrantWords.subject($0.subject)
      return Row(
        id: $0.grantId, title: GrantWords.what($0),
        line: "\(Words.space($0.bot)), \(place)")
    }
  }

  static func automationRows(_ all: [WaitingAutomation]) -> [Row] {
    all.map {
      let bot = "Of \(Words.space($0.bot))"
      return Row(
        id: "\($0.bot)/\($0.slug)", title: Words.space($0.slug),
        line: $0.alsoStopped ? "\(bot). It was stopped before, too" : bot)
    }
  }

  /// Limits each with its sum. The rest by what it is about, once, as the sheet that signs it again says the details.
  static func settingRows(_ all: [WaitingSetting]) -> [Row] {
    var rows: [Row] = []
    for setting in all {
      let row = Row(id: setting.id, title: about(setting), line: sum(setting))
      if !rows.contains(where: { $0.title == row.title && $0.line == row.line }) {
        rows.append(row)
      }
    }
    return rows
  }

  private static func about(_ setting: WaitingSetting) -> String {
    let key = setting.key
    let first = { (mark: Character) in String(key.prefix(while: { $0 != mark })) }
    switch setting.kind {
    case "limit":
      return key == "day" ? "Limit for a day" : key == "month" ? "Limit for a month" : "A limit"
    case "provider_entry":
      return "Models of \(Words.space(String(key.split(separator: "/").last ?? "")))"
    case "bot_permission": return "What \(Words.space(first("."))) may do"
    case "thing_setting" where key.hasPrefix("mcp:"):
      return "The add-on “\(key.split(separator: ":").dropFirst().first ?? "")”"
    default: return "Rules of yours"
    }
  }

  private static func sum(_ setting: WaitingSetting) -> String? {
    guard setting.kind == "limit", case .object(let value) = setting.value,
      case .integer(let micro)? = value["ceilingMicro"]
    else { return nil }
    return (Double(micro) / 1_000_000).formatted(.currency(code: "USD"))
  }
}

extension RestoreView {
  /// How many things the owner has not given back yet, as the page shows them.
  var left: Int {
    signIn.count + grants.count + automations.count + PutBackWords.settingRows(settings).count
  }
}
