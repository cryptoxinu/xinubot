import Foundation
import XinuCards
import XinuProtocol

/// What the app says of an export.
enum ExportWords {
  static let ownKeyToo = "Your recovery key opens it too."
  static let onlyKey =
    "Write this down. Without it nobody can open the export, not even Xinu Bot."

  /// "128 messages in 3 chats, 14 files, 22 facts and 5 notes, about 48 MB."
  static func inIt(_ look: ExportPreview) -> String {
    let chats =
      look.messages == 0
      ? count(look.threads, "chat")
      : "\(count(look.messages, "message")) in \(count(look.threads, "chat"))"
    let parts =
      (look.threads == 0 ? [] : [chats])
      + [(look.files, "file"), (look.facts, "fact"), (look.notes, "note")]
      .filter { $0.0 > 0 }.map { count($0.0, $0.1) }
    guard !parts.isEmpty else { return "There is nothing in this space yet." }
    return "\(list(parts)), about \(size(look.size))."
  }

  /// One sentence for all that stays out, so that nobody finds out later. Nil when nothing does.
  static func notInIt(_ all: [LeftOut]) -> String? {
    var parts: [String] = []
    for part in all.compactMap(words) where !parts.contains(part) { parts.append(part) }
    return parts.isEmpty ? nil : "Not in it: \(list(parts))."
  }

  private static func words(_ left: LeftOut) -> String? {
    let count = left.n
    if count == 0 { return nil }
    let some = { (one: String, many: String) in
      count.map { "\($0.formatted()) \($0 == 1 ? one : many)" } ?? many
    }
    return switch left.what {
    case .vaultValues: "what is in the vault"
    case .otherSpaces: some("thing of another space", "things of other spaces")
    case .notKnownOfWhich:
      some("fact that may belong to another space", "facts that may belong to another space")
    case .privateChats:
      some("chat that is private to another device", "chats that are private to other devices")
    case .forgotten: "what you had forgotten"
    case .lostFiles: some("file that is lost", "files that are lost")
    case .signIns: "sign-ins"
    case .permissions: "permissions"
    case .log: "the log"
    case .workingCopies: "working copies of your bots"
    case .unknown: "things that this version of the app has no name for"
    }
  }

  static func title(_ state: ExportState) -> String {
    let space = Words.space(state.space)
    return switch state.state {
    case .waiting, .making: "Packing \(space)"
    case .ready: "\(space) is packed"
    case .saved: "\(space) is saved"
    case .stopped, .failed, .unknown: "\(space) was not exported"
    }
  }

  static func line(_ state: ExportState) -> String {
    switch state.state {
    case .waiting: "It begins as soon as your Mac has a moment. You can close the app."
    case .making: "You can go on with something else, or close the app."
    case .ready:
      "\(state.size.map { "\(size($0)), sealed. " } ?? "")Your Mac keeps it for a day."
    case .saved:
      "Your Mac has deleted its copy. The file opens in Xinu Host, with “Open an Export…”."
    case .stopped, .failed, .unknown: why(state)
    }
  }

  private static func why(_ state: ExportState) -> String {
    switch state.why {
    case .diskFull:
      state.short.map { "Your Mac needs \(size($0)) more room for it." }
        ?? "The disk of your Mac is full."
    case .purged: "Things were deleted for good while it was made, again and again. Try once more."
    case .expired: "It was not saved within a day, so your Mac deleted it."
    case .owner: "You ended it."
    case .damaged: "The file on your Mac was damaged. Nothing of it was kept."
    case .restored: "Your Mac came back from a backup in the meantime."
    case .error, .unknown, nil: "Something went wrong on your Mac. Nothing of it was kept."
    }
  }

  static func noRoom(missing: Int64) -> String {
    "This device needs \(size(Int(missing))) more room for it."
  }
  static func noRoomThere(_ short: Int) -> String {
    "Your Mac needs \(size(short)) more room for this."
  }

  /// What the card on "You" says.
  static func card(_ open: ExportState?) -> String {
    switch open?.state {
    case .ready: "\(open.map { Words.space($0.space) } ?? "") is ready to save"
    case .waiting, .making: "\(open.map { Words.space($0.space) } ?? "") is being packed"
    default: "Take a space along"
    }
  }

  /// The day in digits, so that several sort by it in every language.
  static func fileName(_ space: Slug, at date: Date, zone: TimeZone = .current) -> String {
    let day = date.formatted(Date.ISO8601FormatStyle(timeZone: zone).year().month().day())
    return "Xinu \(Words.space(space)) \(day).tar.age"
  }

  private static func size(_ bytes: Int) -> String {
    Int64(bytes).formatted(.byteCount(style: .file))
  }
  private static func count(_ number: Int, _ one: String) -> String {
    "\(number.formatted()) \(one)\(number == 1 ? "" : "s")"
  }
  private static func list(_ words: [String]) -> String {
    words.formatted(.list(type: .and).locale(Locale(identifier: "en")))
  }
}
