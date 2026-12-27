import Foundation
import XinuCards
import XinuProtocol

/// What the app says about the changes of a row.
enum RecordWords {
  static let title = "What changed"
  static let nothing = "Nothing was changed yet"
  static let gone = "Its values were deleted"
  /// One of which no name can be said.
  static let row = String(localized: "A row")

  /// Said after an Undo of many rows.
  static func stayed(_ rows: Int) -> String {
    rows == 1
      ? String(localized: "One row was changed since and stays as it is.")
      : String(localized: "\(rows) rows were changed since and stay as they are.")
  }

  /// "next_step_due" as a person writes it.
  static func field(_ name: String) -> String {
    let words = name.replacing("_", with: " ")
    return words.prefix(1).uppercased() + words.dropFirst()
  }

  /// "Poppy added it" is not said: who made it stands before it, "You, on iPhone".
  static func what(_ revision: RecordRevision) -> String {
    switch revision.change {
    case .added: "added"
    case .removed: "removed"
    case .undone: "took back a change"
    case .changed where !revision.changes.isEmpty && revision.changes.allSatisfy(\.isConfirmed):
      "confirmed"
    case .changed, .unknown: "changed"
    }
  }

  static func value(_ text: String) -> String { text.isEmpty ? "empty" : text }

  /// The rows behind a card, each with its name. Two parts of one line cannot be mixed up: no id holds a space.
  static func parameters(_ rows: [(id: RecordId, name: String)]) -> [String: String] {
    [
      "rows": rows.map {
        "\($0.id) \($0.name.split(whereSeparator: \.isNewline).joined(separator: " "))"
      }
      .joined(separator: "\n")
    ]
  }
  static func rows(_ parameters: [String: String]) -> [RecordRow] {
    (parameters["rows"] ?? "").split(separator: "\n").map { line in
      let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
      return RecordRow(id: parts.first ?? "", name: parts.count > 1 ? parts[1] : "")
    }
  }
}

extension RecordChange {
  /// The value stood there already, and somebody said that it holds.
  var isConfirmed: Bool { before == after }
}

struct RecordRow: Hashable, Identifiable {
  let id: RecordId
  let name: String
}
