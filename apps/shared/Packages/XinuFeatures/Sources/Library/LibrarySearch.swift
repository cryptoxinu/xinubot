import Foundation
import XinuCards
import XinuProtocol
import XinuSync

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
  let title: String
  var place: Place { .file(id) }

  init?(_ entry: HomeEntry, in folder: String) {
    let prefix = folder + "/"
    guard entry.path.hasPrefix(prefix) else { return nil }
    let name = entry.path.dropFirst(prefix.count)
    guard name.wholeMatch(of: /[A-Za-z0-9_][A-Za-z0-9._-]{0,99}\.md/) != nil else { return nil }
    id = entry.path
    let stem = String(name.dropLast(3))
    let label = stem.replacing("-", with: " ").replacing("_", with: " ")
      .trimmingCharacters(in: .whitespaces)
    title = label.isEmpty ? stem : label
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
