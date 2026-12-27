import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

enum LibraryScope: Equatable {
  case bot(Slug)
  case space(Slug)

  var bot: Slug? { if case .bot(let bot) = self { bot } else { nil } }
  var kind: String { bot == nil ? "Space" : "Bot" }

  @MainActor func name(in roster: RosterModel) -> String {
    switch self {
    case .bot(let bot): roster.name(of: bot)
    case .space(let space): Words.space(space)
    }
  }

  @MainActor func label(in roster: RosterModel) -> String {
    "\(kind), \(name(in: roster))"
  }
}

/// Keep only the owner's choices on the way back. Resolve the bots in a space afresh.
@MainActor @Observable
final class LibrarySelection {
  var scope: LibraryScope
  var words = ""

  init(bot: Slug?, roster: RosterModel?) {
    scope =
      bot.map(LibraryScope.bot)
      ?? .space(roster?.spaces(of: nil).first ?? SignInFlow.usualSpaces[0])
  }

  func search(in roster: RosterModel) -> LibrarySearch {
    switch scope {
    case .bot(let bot): LibrarySearch(.bot(bot), words: words)
    case .space(let space):
      LibrarySearch(.space(space, bots: roster.bots(in: space).map(\.slug).sorted()), words: words)
    }
  }
}

/// A bot across its spaces, or one space across the bots that work there.
struct LibrarySearch: Hashable, Sendable {
  enum Scope: Hashable, Sendable {
    case bot(Slug)
    case space(Slug, bots: [Slug])
  }

  let scope: Scope
  let words: String

  init(_ scope: Scope, words: String = "") {
    self.scope = scope
    self.words = words.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  var bot: Slug? { if case .bot(let bot) = scope { bot } else { nil } }
  var space: Slug? { if case .space(let space, _) = scope { space } else { nil } }

  var bots: [Slug] {
    switch scope {
    case .bot(let bot): [bot]
    case .space(_, let bots): bots
    }
  }

  var folder: String {
    switch scope {
    case .bot(let bot): "\(HomePath.bot(bot))/notes"
    case .space(let space, _): "spaces/\(space)/notes"
    }
  }

  func files(after: String?) -> String {
    ReadPath.path(
      "/library/files",
      ["bot": bot, "space": space, "q": words.isEmpty ? nil : words, "after": after])
  }

  func tasks(after: String?) -> String {
    ReadPath.path("/tasks", ["bot": bot, "space": space, "after": after])
  }

  func matches(_ values: String...) -> Bool {
    words.isEmpty || values.contains { $0.localizedStandardContains(words) }
  }

  func includes(_ task: LibraryTask) -> Bool {
    let row = task.record
    if let bot, row.fromBot != bot, row.toBot != bot { return false }
    if let space, row.space != space { return false }
    if words.isEmpty { return true }
    return matches(
      row.title, task.detail, task.state, row.fromBot ?? "", row.toBot ?? "", Words.space(row.space)
    )
  }
}

struct LibraryNote: Identifiable {
  let id: String
  let scope: LibraryScope
  let filename: String
  let title: String
  var place: Place { .file(id) }

  init?(_ entry: HomeEntry, in folder: String) {
    guard entry.path.hasPrefix(folder + "/") else { return nil }
    self.init(entry.path)
  }

  init?(_ path: String) {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 4, !parts[1].isEmpty, parts[2] == "notes" else { return nil }
    switch parts[0] {
    case "bots": scope = .bot(String(parts[1]))
    case "spaces": scope = .space(String(parts[1]))
    default: return nil
    }
    let name = parts[3]
    guard name.wholeMatch(of: /[A-Za-z0-9_][A-Za-z0-9._-]{0,99}\.md/) != nil else { return nil }
    id = path
    filename = String(name)
    let stem = String(name.dropLast(3))
    let label = stem.replacing("-", with: " ").replacing("_", with: " ")
      .trimmingCharacters(in: .whitespaces)
    title = label.isEmpty ? stem : label
  }

  /// VoiceOver can omit punctuation, turning two distinct filenames into the same words.
  @MainActor func spokenName(in roster: RosterModel) -> String {
    let name = filename.replacing("-", with: " dash ").replacing("_", with: " underscore ")
      .replacing(".", with: " dot ")
    return "\(name), \(scope.label(in: roster))"
  }
}

struct LibraryAbility: Identifiable {
  let bot: Slug
  let row: TaskRow
  var id: String { "\(bot)/\(row.name)" }
}

/// The gateway has already excluded lost files and references this device cannot see.
struct LibraryDocument: Identifiable {
  struct ID: Hashable {
    let blob: Sha256
    let name: String
  }
  let record: LibraryFile
  var id: ID { ID(blob: record.blob, name: record.name) }
  var file: ShownFile { ShownFile(name: record.name, blob: record.blob, size: record.size) }
}

/// Only the words meant for the reader, including what came back. The rest of the body is bookkeeping.
struct LibraryTask: Identifiable {
  let record: TaskRecord
  var id: TaskId { record.id }

  var state: String {
    switch record.state {
    case .open: "Waiting"
    case .claimed: "Working"
    case .done: "Done"
    case .cancelled: "Cancelled"
    case .unknown: "State unknown"
    }
  }

  var detail: String {
    var parts: [String] = []
    if case .string(let text) = record.body["text"], text != record.title { parts.append(text) }
    if case .array(let notes) = record.body["notes"] {
      for case .object(let note) in notes {
        if case .string(let text) = note["text"] { parts.append(text) }
      }
    }
    if case .object(let report) = record.body["report"], case .string(let text) = report["text"] {
      parts.append(text)
    }
    return parts.filter { !$0.isEmpty }.joined(separator: "\n\n")
  }
}
