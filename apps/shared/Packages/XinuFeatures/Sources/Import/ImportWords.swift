import Foundation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What the app says while an earlier assistant comes over. Tasks and routines are called what they are called here.
enum ImportWords {
  static let pick = "Pick the folder of your earlier assistant, or a zip of it."
  static let looks = "Looking through it"
  static let reads = "Reading it"
  static let readsOn = "It goes on when you close this. A card in the chat brings you back."
  static let promise = "Nothing in it is run, and nothing holds before you say so."
  static let off = "Bots, tasks and routines come one by one. Routines come switched off."

  @MainActor static let takeBack: LocalizedStringKey = "Take this import back"
  @MainActor static let takesBack: LocalizedStringKey =
    "Everything that came with it goes: what it knew, notes, tasks, routines and conversations. Its bots are put away."

  /// "2 bots, 41 things it knew about you, 3 tasks, 6 routines."
  static func found(_ found: ImportFound) -> String {
    let all = [
      several(found.bots, "bot", "bots"),
      several(found.known, "thing it knew about you", "things it knew about you"),
      several(found.tasks, "task", "tasks"), several(found.routines, "routine", "routines"),
      several(found.conversations, "old conversation", "old conversations"),
    ].compactMap(\.self)
    return all.isEmpty ? "Nothing to bring over." : all.joined(separator: ", ") + "."
  }
  static func notRead(_ count: Int) -> String? {
    several(count, "file", "files").map { "\($0) not read" }
  }
  private static func several(_ count: Int, _ one: String, _ more: String) -> String? {
    count == 0 ? nil : "\(count) \(count == 1 ? one : more)"
  }

  static func why(_ reason: String) -> String {
    switch reason {
    case "sensitive_path": "It may hold a key or a sign-in, so it was not opened"
    case "secret_only": "It is a secret, and no memory"
    case "unsupported_format": "This kind of file cannot be read here"
    case "unsupported_schedule": "Its time has no equal here"
    case "too_large": "Too large"
    case "link": "A link, which is not followed"
    case "binary": "No text"
    case "unreadable": "It could not be read"
    case "duplicate": "It is here already"
    case "over_limit": "More than one import takes"
    case "empty": "Nothing stands in it"
    case "other_space": "It belongs to the other space"
    case "previously_rejected": "You did not want it before"
    case "forgotten": "You had it forgotten"
    case "changed": "It is not what was counted, or came after it"
    case "not_reached": "The import ended before it"
    case "invalid": "It is not whole, or has no place here"
    default: "Nothing here takes this over"
    }
  }

  static func problem(_ error: any Error) -> String {
    switch error {
    case WorkspaceError.tooLarge: tooLarge
    case DaemonError.refused(let body) where body.maxBytes != nil: tooLarge
    case let failure as ImportFailure: problem(failure.reason)
    case is CocoaError: "This could not be opened. Pick it once more."
    default: Words.problem(error)
    }
  }
  static let tooLarge =
    "This is too large to send (50 MB). Pick the folder in the app on the Mac where your bots live, or leave out what is not needed."

  private static func problem(_ reason: String?) -> String {
    switch reason {
    case "whole_disk", "home_folder": "That is far more than your assistant. Pick its own folder."
    case "own_data":
      "That folder belongs to Xinu Bot itself. Pick the one of your earlier assistant."
    case "broken": "This zip is not whole. Make it again, or pick the folder."
    case "too_large": tooLarge
    default: "Your Mac could not go through it. Pick it once more."
    }
  }

  /// The Mac has the folder no more for the conversations in it.
  static func tapProblem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error,
      body.details?["reason"] == .string("folder_gone")
    else { return Words.problem(error) }
    return pickAgain
  }

  // MARK: Old conversations

  /// What the daemon says of an import whose folder or archive it has no more.
  static let pickAgain = "The folder has to be picked once more for the conversations in it."
  static let history = "Searchable as history, never used as what I know about you."

  /// "412 conversations, March 2025 to November 2026"
  static func conversations(_ count: Int, from: Millis?, to: Millis?) -> String {
    let all = several(count, "conversation", "conversations") ?? "No conversations"
    guard let from, let to else { return all }
    let month = { (at: Millis) in
      Date(millis: at).formatted(.dateTime.month(.wide).year())
    }
    let (first, last) = (month(from), month(to))
    return first == last ? "\(all), \(first)" : "\(all), \(first) to \(last)"
  }

  /// What stands below the line of the conversations, as far as the Mac is with them.
  static func below(_ chats: ImportedChats) -> String {
    let count = chats.leftOut ?? 0
    let left = several(count, "conversation was left out", "conversations were left out").map {
      "\($0). The import report explains why."
    }
    return switch chats.state {
    case .open where chats.pickAgain == true: pickAgain
    case .failed where chats.pickAgain == true:
      left.map { "\($0) Pick the folder again for a new count." }
        ?? "Not all of them came over. The folder has to be picked once more for the rest."
    case .reading: "Your Mac reads them now. It goes on when you close this."
    case .kept:
      [
        "They are here. You find them in what your bots know.",
        left,
        (chats.since ?? 0) == 0
          ? nil : "More has come since they were counted. Import the folder once more for it.",
      ].compactMap(\.self).joined(separator: " ")
    case .failed: "Not all of them came over. Keep them once more, and it goes on."
    default: history
    }
  }

  // MARK: The list

  static func keep(_ count: Int) -> String { "Keep \(count) ticked" }
  static func kept(_ count: Int) -> String {
    count == 1 ? "1 thing is kept." : "\(count) things are kept."
  }
  static func knew(by bot: String?) -> String {
    bot.map { "What \($0) knew" } ?? "What it knew"
  }
  static func brings(_ bot: ImportedBot) -> String? {
    if bot.into == true { return "Goes into your bot of this name" }
    return several(bot.brings, "task or routine waits for it", "tasks and routines wait for it")
  }
  static func waits(for bot: String) -> String { "After \(bot) is here" }
  /// Where a line comes from, and all that the Mac remarks on it.
  static func below(_ line: ImportedLine) -> String {
    ([line.source] + line.notes).filter { !$0.isEmpty }.joined(separator: "\n")
  }
  static func against(_ text: String) -> String { "Now known: \(text)" }
}

/// Tells an earlier assistant from any other archive, by the names in it. Nothing is unpacked.
enum EarlierAssistant {
  private static let marks: Set<String> = [
    "soul.md", "identity.md", "memory.md", "bot.yaml", "conversations.json",
    "conversations-000.json",
  ]
  /// So much of the list of an archive is read. An assistant has its own files near the top.
  private static let most = 4_000_000

  static func isIn(zip url: URL) -> Bool {
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    guard let file = try? FileHandle(forReadingFrom: url) else { return false }
    defer { try? file.close() }
    guard let size = try? file.seekToEnd(),
      let tail = read(file, from: size - min(size, 65_557), 65_557),
      let end = tail.range(of: Data([0x50, 0x4b, 5, 6]), options: .backwards)?.lowerBound,
      tail.count - end >= 22,
      let names = read(
        file, from: UInt64(number(tail, end + 16, 4)), min(number(tail, end + 12, 4), most))
    else { return false }
    var at = 0
    while at + 46 <= names.count, number(names, at, 4) == 0x0201_4b50 {
      let length = number(names, at + 28, 2)
      guard at + 46 + length <= names.count else { return false }
      let name = String(decoding: names[(at + 46)..<(at + 46 + length)], as: UTF8.self)
      if let last = name.split(separator: "/").last, marks.contains(last.lowercased()) {
        return true
      }
      at += 46 + length + number(names, at + 30, 2) + number(names, at + 32, 2)
    }
    return false
  }

  private static func read(_ file: FileHandle, from: UInt64, _ count: Int) -> Data? {
    guard (try? file.seek(toOffset: from)) != nil else { return nil }
    return (try? file.read(upToCount: count)).map { Data($0) }
  }
  private static func number(_ data: Data, _ at: Int, _ bytes: Int) -> Int {
    (0..<bytes).reduce(0) { $0 | Int(data[at + $1]) << (8 * $1) }
  }
}
