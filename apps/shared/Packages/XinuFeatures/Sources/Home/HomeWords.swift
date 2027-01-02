import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the app says about the owner's files and their history.
enum HomeWords {
  static let offline =
    "Your Mac cannot be reached. What you write stays on this page until it is back."

  /// "1,204 of 1,500 characters", or only how many there are.
  static func count(_ count: Int, of cap: Int?) -> String {
    guard let cap else { return count == 1 ? "1 character" : "\(count.formatted()) characters" }
    return "\(count.formatted()) of \(cap.formatted()) characters"
  }

  static func title(_ path: String) -> String {
    switch path {
    case HomePath.profile: "About you"
    case HomePath.standing: "Always"
    case _ where path.hasSuffix("/SOUL.md"): "How it is"
    case _ where path.hasSuffix("/MEMORY.md"): "What it keeps in mind"
    case _ where path.hasSuffix("/corrections.md"): "Corrections"
    default: "The text"
    }
  }

  /// The same beside other files, so with whose it is. Nil for a file that has no such name: then its path says more.
  static func title(_ path: String, _ name: (Slug) -> String) -> String? {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    if path == HomePath.profile || path == HomePath.standing { return title(path) }
    if path == HomePath.audiences { return "Who hears which voice" }
    guard parts.count > 2 else { return nil }
    if parts[0] == "bots" {
      let bot = parts[1]
      switch path {
      case HomePath.soul(bot): return "How \(name(bot)) is"
      case HomePath.settings(bot): return "How \(name(bot)) is set up"
      case _ where parts.count == 5 && path == HomePath.memory(bot, parts[3]):
        return "What \(name(bot)) keeps in mind in \(Words.space(parts[3]))"
      default: return nil
      }
    }
    let voice = parts[2]
    switch path {
    case HomePath.card(voice): return "The voice “\(Words.space(voice))”"
    case HomePath.corrections(voice): return "Corrections of the voice “\(Words.space(voice))”"
    default: return nil
    }
  }

  /// What the file is for, over the field.
  static func use(_ path: String) -> String? {
    switch path {
    case HomePath.profile:
      "Who you are and what matters to you. Every bot reads it before it answers."
    case HomePath.standing:
      "What always holds, in a few sentences. Every bot reads it before it answers."
    case _ where path.hasSuffix("/SOUL.md"):
      "Its character and how it works. It reads this before each answer."
    case _ where path.hasSuffix("/MEMORY.md"):
      "The little that it always has at hand. The rest it looks up when it needs it."
    case _ where path.hasSuffix("/corrections.md"):
      "What you put right in its drafts. It reads this before it writes the next one."
    default: nil
    }
  }

  // MARK: The history

  /// "You changed it", "Poppy changed it, and you said yes".
  static func what(_ change: HomeChange, _ name: (Slug) -> String) -> String {
    let who = who(change, name)
    return switch change.verb {
    case "create": "\(who) made it"
    case "remove": "\(who) removed it"
    case "accept": "You said yes to a suggestion"
    case "revert": "\(who) took a change back"
    case "import": "\(who) brought it from outside"
    case "forget": "Something was forgotten"
    default: "\(who) changed it"
    }
  }

  private static func who(_ change: HomeChange, _ name: (Slug) -> String) -> String {
    let parts = change.actor.split(separator: ":", maxSplits: 1).map(String.init)
    return switch parts.first {
    case "owner": "You"
    case "bot": parts.count > 1 ? name(parts[1]) : "A bot"
    default: "Xinu Bot"
    }
  }

  static func stays(_ change: HomeChange) -> String? {
    switch change.reason {
    case .done: "This was taken back already."
    case .first: "The first change cannot be taken back. Change the text instead."
    case .remove: "To remove this bot, choose Remove on its “How it works” page."
    case .unavailable: "The changes needed to take this back cannot be shown here."
    case .later:
      "A later change touched the same lines. Take that one back first, or change the text."
    case nil: nil
    }
  }

  struct FileDiff: Equatable, Identifiable {
    let path: String
    let text: String
    var id: String { path }
  }

  /// One part for each file, without the lines that only name files and places.
  static func files(_ diff: String) -> [FileDiff] {
    var lines = diff.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    if lines.last?.isEmpty == true { lines.removeLast() }
    var files: [(path: String, lines: [String])] = []
    var at = 0
    while at < lines.count {
      // A line that was taken away can begin with dashes too, so the three are looked for together.
      if at + 1 < lines.count, lines[at].hasPrefix("--- "), lines[at + 1].hasPrefix("+++ "),
        at + 2 >= lines.count || lines[at + 2].hasPrefix("@@ ") || lines[at + 2].isEmpty
      {
        let names = [lines[at], lines[at + 1]].map { String($0.dropFirst(4)) }
        files.append((names.first { $0 != "/dev/null" } ?? "", []))
        at += 2
      } else {
        let line = lines[at]
        if line.hasPrefix("@@ ") {
          // Between two places of one file.
          if files.last?.lines.isEmpty == false { files[files.count - 1].lines.append(" …") }
        } else if !line.hasPrefix("\\ "), !files.isEmpty {
          files[files.count - 1].lines.append(line)
        }
        at += 1
      }
    }
    return files.map { FileDiff(path: $0.path, text: $0.lines.joined(separator: "\n")) }
  }
}
