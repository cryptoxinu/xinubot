import Foundation
import Synchronization
import XinuProtocol
import XinuStore

/// What the owner chose to see of a tracker.
struct TrackerChoice: Equatable, Sendable {
  struct Sort: Equatable, Sendable {
    let field: String
    let isDown: Bool
  }
  enum Only: Hashable, Sendable {
    /// Nil: those in which the field is empty.
    case value(field: String, String?)
    case fromOutside
  }

  var view: String?
  var sort: Sort?
  var only: Only?
  var words = ""

  var isEverything: Bool {
    view == nil && only == nil && words.allSatisfy(\.isWhitespace)
  }

  /// Without what may repeat the text of a row: that text can be gone for good by now.
  var withoutTexts: TrackerChoice {
    var choice = self
    choice.words = ""
    if case .value? = only { choice.only = nil }
    return choice
  }
}

/// All rows of one tracker as this device read them last. Sorting, filtering and the saved views work on them alone, so
/// they need no connection.
struct TrackerCopy: Sendable {
  /// A saved view as the daemon worked it out: "now" in its rule was the moment at which it was read.
  struct Seen: Codable, Equatable, Sendable {
    let columns: [String]
    let ids: [RecordId]
  }

  /// The tracker without its rows.
  let head: TrackerPage
  private(set) var rows: [TrackerRow]
  let views: [String: Seen]
  let people: [String: String]
  let readAt: Date
  /// The places on whose clocks its times are.
  let zones: [String]
  private let index: TrackerIndex

  /// `before` is what this device had of the same tracker, with the words of its rows. After something was deleted for good
  /// there is none.
  init(
    _ page: TrackerPage, views: [String: Seen] = [:], people: [String: String] = [:],
    readAt: Date, after before: TrackerCopy? = nil
  ) {
    rows = page.rows
    var head = page
    head.rows = []
    self.head = head
    self.views = views
    self.people = people
    self.readAt = readAt
    let isAlike = before?.head.fields == page.fields && before?.people == people
    index = isAlike ? before?.index ?? TrackerIndex() : TrackerIndex()
    let times = page.fields.filter { $0.type == .datetime }.map(\.name)
    var zones: Set<String> = []
    for row in page.rows {
      for name in times {
        if case .object(let time)? = row.data[name], case .string(let zone)? = time["timeZone"] {
          zones.insert(zone)
        }
      }
    }
    self.zones = zones.filter { TimeZone(identifier: $0) != nil }.sorted()
  }

  /// Nil: the tracker was gone, or an earlier version of the app wrote this.
  @concurrent nonisolated static func opened(_ stored: ListCopy) async -> TrackerCopy? {
    guard let kept = stored.read(as: TrackerKept.self) else { return nil }
    return of(kept, readAt: Date(timeIntervalSince1970: Double(stored.readAt) / 1000), after: nil)
  }

  @concurrent nonisolated static func made(
    _ kept: TrackerKept, readAt: Date, after before: TrackerCopy?
  ) async -> TrackerCopy? { of(kept, readAt: readAt, after: before) }

  private static func of(_ kept: TrackerKept, readAt: Date, after before: TrackerCopy?)
    -> TrackerCopy?
  {
    kept.page.map {
      TrackerCopy($0, views: kept.views, people: kept.people, readAt: readAt, after: before)
    }
  }

  /// What the owner can look for in a row.
  private func words(of row: TrackerRow) -> String {
    index.words(of: row) {
      TrackerOrder.folded(
        head.fields.compactMap { value($0, of: row) }.joined(separator: " \u{B7} "))
    }
  }

  func field(_ name: String) -> TrackerField? { head.fields.first { $0.name == name } }
  func row(_ id: RecordId) -> TrackerRow? { rows.first { $0.id == id } }

  /// The more rows there are than this device has read.
  var unread: Int { max(0, head.total - rows.count) }

  /// The first column names the row, so it is always there.
  func columns(_ choice: TrackerChoice) -> [TrackerField] {
    let names = choice.view.flatMap { views[$0]?.columns } ?? head.columns
    let columns = names.compactMap(field)
    return columns.isEmpty ? head.fields : columns
  }

  func name(of row: TrackerRow) -> String {
    let named = head.key.compactMap(field) + head.fields
    return named.lazy.compactMap { value($0, of: row) }.first ?? String(localized: "A row")
  }

  func value(_ field: TrackerField, of row: TrackerRow) -> String? {
    TrackerWords.value(
      row.data[field.name], field, people: people, shown: row.shown[field.name])
  }

  func shown(_ choice: TrackerChoice) -> [TrackerRow] {
    var found = rows
    if let view = choice.view.flatMap({ views[$0] }) {
      let all = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
      found = view.ids.compactMap { all[$0] }
    }
    if let only = choice.only { found = found.filter { fits($0, only) } }
    let sought = TrackerOrder.folded(choice.words)
    if !sought.isEmpty { found = found.filter { words(of: $0).contains(sought) } }
    guard let sort = choice.sort, let field = field(sort.field) else { return found }
    return TrackerOrder.sorted(found, by: field, isDown: sort.isDown)
  }

  private func fits(_ row: TrackerRow, _ only: TrackerChoice.Only) -> Bool {
    switch only {
    case .fromOutside: row.origin == .untrusted || row.origin == .imported
    case .value(let field, let wanted):
      switch row.data[field] {
      case nil, .null?: wanted == nil
      case .some(let value):
        wanted.map(TrackerOrder.folded) == TrackerOrder.folded(TrackerOrder.text(value))
      }
    }
  }

  struct Kind: Equatable, Sendable, Identifiable {
    let field: TrackerField
    /// Nil stands for the rows in which it is empty.
    let values: [String?]
    var id: String { field.name }
  }

  /// More values than these are for the search field.
  private static let mostValues = 12

  /// What the rows can be told apart by: the options of a choice, and a text that says the same few things again and
  /// again, as the period of a figure does.
  var kinds: [Kind] {
    head.fields.compactMap { field in
      guard field.type == .select || field.type == .text else { return nil }
      var values: [String] = []
      var folded: Set<String> = []
      var hasEmpty = false
      for row in rows {
        guard case .string(let text)? = row.data[field.name] else {
          hasEmpty = true
          continue
        }
        if folded.insert(TrackerOrder.folded(text)).inserted { values.append(text) }
        if field.type == .text, values.count > Self.mostValues { return nil }
      }
      if field.type == .select {
        values = (field.options ?? []).filter { values.contains($0) }
      } else {
        guard values.count < rows.count else { return nil }
        values.sort {
          TrackerOrder.compare(.words(TrackerOrder.folded($0)), .words(TrackerOrder.folded($1)))
            == .orderedAscending
        }
      }
      guard values.count + (hasEmpty ? 1 : 0) > 1 else { return nil }
      return Kind(field: field, values: values.map(Optional.some) + (hasEmpty ? [nil] : []))
    }
  }

  var hasOutside: Bool { rows.contains { fits($0, .fromOutside) } }

  /// Its key is what tells a row from the others, so one part of that has to stay.
  func mayEmpty(_ field: TrackerField, of row: TrackerRow) -> Bool {
    guard head.key.contains(field.name) else { return true }
    return head.key.contains { name in
      guard name != field.name, let value = row.data[name], value != .null else { return false }
      if case .string(let text) = value { return !text.allSatisfy(\.isWhitespace) }
      return true
    }
  }

  /// The row as the daemon has it by now, and whose word that is.
  mutating func put(_ data: JSONObject, rev: Int, origin: Origin, in id: RecordId) {
    guard let place = rows.firstIndex(where: { $0.id == id }) else { return }
    rows[place].data = data
    rows[place].rev = rev
    rows[place].origin = origin
    rows[place].shown = [:]
  }

  mutating func remove(_ id: RecordId) { rows.removeAll { $0.id == id } }
}

/// The words of each row, for the search. They are put together when somebody searches first, and once for each revision.
private final class TrackerIndex: Sendable {
  private struct Entry {
    let rev: Int
    let words: String
  }
  private let known = Mutex<[RecordId: Entry]>([:])

  func words(of row: TrackerRow, _ make: () -> String) -> String {
    if let entry = known.withLock({ $0[row.id] }), entry.rev == row.rev { return entry.words }
    let words = make()
    known.withLock { $0[row.id] = Entry(rev: row.rev, words: words) }
    return words
  }
}
