import Foundation
import GRDB
import XinuProtocol

/// This device's unsent text of one thread.
public struct ComposerText: Sendable, Equatable {
  public var text: UnsentText
  /// Only this device knows whether the draft is a question beside the work.
  public var isBeside = false
  /// The revision this text grew from. A message names it, and the daemon clears only that one.
  public var baseRev: Int
  /// It changed since the daemon last took it.
  public var dirty: Bool
  /// What the other device wrote at the same time, and its revision. It stays on offer until the owner chooses, or
  /// until this device's own text is gone: then it takes the empty field.
  public var other: UnsentText?
  public var otherRev: Int?
  /// So many files were picked and are not here yet. Whoever finds some that nobody reads any more has lost them.
  public var awaited = 0

  public static let empty = ComposerText(
    text: UnsentText(text: "", ranges: [], attachments: []), baseRev: 0, dirty: false, other: nil)

  fileprivate mutating func take(_ words: UnsentText) {
    if words != text.withoutFiles { isBeside = false }
    text = text.taking(words)
  }
}

/// The sealed draft keeps the flat shape of UnsentText. Older drafts have no destination,
/// and the extra field never goes into owner state.
private struct StoredDraft: Codable {
  let text: String
  let ranges: [XinuProtocol.TextRange]
  let attachments: [AttachmentBlock]
  let beside: Bool?

  init(_ draft: ComposerText) {
    text = draft.text.text
    ranges = draft.text.ranges
    attachments = draft.text.attachments
    beside = draft.isBeside ? true : nil
  }

  var words: UnsentText { UnsentText(text: text, ranges: ranges, attachments: attachments) }
}

extension UnsentText {
  public var isEmpty: Bool { text.isEmpty && attachments.isEmpty }
  public var hasWords: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
  }
  /// As other devices see it.
  public var withoutFiles: UnsentText { UnsentText(text: text, ranges: ranges, attachments: []) }

  /// With earlier words before it.
  public func after(_ earlier: UnsentText) -> UnsentText { earlier.followed(by: self) }

  /// The words of another device over what is here. The files that were picked here stay.
  func taking(_ words: UnsentText) -> UnsentText {
    UnsentText(
      text: words.text, ranges: words.ranges,
      attachments: words.attachments.isEmpty ? attachments : words.attachments)
  }
}

extension Store {
  /// Takes an entry when its revision is higher than the one here. Returns whether it changed something. Only a page
  /// brings a counter: before a live entry an earlier one may have been missed.
  @discardableResult
  public func applyState(_ entries: [OwnerStateEntry], stateSeq: Int? = nil) async throws -> Bool {
    try await db.write { db in
      var changed = false
      for entry in entries {
        let known = try Int.fetchOne(
          db, sql: "SELECT rev FROM owner_state WHERE key = ?", arguments: [entry.key])
        if entry.rev > known ?? -1 {
          try put(entry, db)
          changed = true
        }
      }
      if let stateSeq {
        try db.execute(
          sql: "UPDATE link SET state_seq = max(state_seq, ?)", arguments: [stateSeq])
      }
      return changed
    }
  }

  func put(_ entry: OwnerStateEntry, _ db: Database) throws {
    try db.execute(
      sql: "INSERT OR REPLACE INTO owner_state (key, rev, json) VALUES (?, ?, sealed(?))",
      arguments: [entry.key, entry.rev, try encoded(entry)])
    guard entry.key.hasPrefix("unsent:") else { return }
    try takeOver(entry, thread: String(entry.key.dropFirst("unsent:".count)), db)
  }

  /// The other device's text replaces an unchanged one here. When both changed, this device keeps its own and offers
  /// the other.
  private func takeOver(_ entry: OwnerStateEntry, thread: String, _ db: Database) throws {
    let theirs =
      (try? decoded(UnsentText.self, encoded(entry.value))) ?? ComposerText.empty.text
    var mine = try XinuStore.composer(thread, db)
    guard entry.rev > max(mine.baseRev, mine.otherRev ?? 0) else { return }
    let isOwn = try entry.deviceId == String.fetchOne(db, sql: "SELECT device FROM link")
    if try isOwn && knows(thread, db) {
      // What this device put comes back. The field is newer, also when it was emptied by Send, and goes on top.
      (mine.baseRev, mine.dirty) = (entry.rev, theirs != mine.text.withoutFiles)
      (mine.other, mine.otherRev) = (nil, nil)
    } else if theirs.isEmpty || theirs == mine.text.withoutFiles {
      // Nothing of another device is left that this text could write over.
      mine.baseRev = entry.rev
      (mine.other, mine.otherRev) = (nil, nil)
      if !mine.dirty { mine.take(theirs) }
      if theirs == mine.text.withoutFiles { mine.dirty = false }
    } else if mine.dirty || mine.other != nil {
      (mine.other, mine.otherRev) = (theirs, entry.rev)
    } else {
      mine.take(theirs)
      mine.baseRev = entry.rev
    }
    try putComposer(mine, thread, db)
  }

  /// Something was written here before, or came here.
  private func knows(_ thread: ThreadId, _ db: Database) throws -> Bool {
    try Bool.fetchOne(
      db, sql: "SELECT EXISTS (SELECT 1 FROM composer WHERE thread_id = ?)", arguments: [thread])!
  }

  public func state(_ key: OwnerStateKey) async throws -> OwnerStateEntry? {
    try await db.read { try XinuStore.state($0, key) }
  }

  // MARK: Composer

  public func composer(_ thread: ThreadId) async throws -> ComposerText {
    try await db.read { try XinuStore.composer(thread, $0) }
  }

  /// Every change is kept here at once; the daemon gets it a second after typing stops.
  public func type(_ text: UnsentText, in thread: ThreadId, beside: Bool? = nil) async throws {
    try await change(thread) {
      if let beside { $0.isBeside = beside }
      guard $0.text != text else { return }
      $0.text = text
      $0.dirty = true
    }
  }

  /// Words that the owner gave outside the app, below what stands here now. It takes no word away. `quoted`: text that
  /// came along with them and is not theirs. It keeps that mark in the field.
  public func write(_ words: String, quoted: String? = nil, in thread: ThreadId) async throws {
    var given = UnsentText(text: words, ranges: [], attachments: [])
    if let quoted, !quoted.isEmpty {
      let marked = "“\(quoted)”"
      let range = TextRange(start: 0, end: marked.utf16.count, kind: .quoted)
      // What is typed below it is not part of it.
      given = given.followed(by: UnsentText(text: marked + "\n", ranges: [range], attachments: []))
    }
    try await change(thread) { [given] in
      $0.text = $0.text.followed(by: given)
      $0.dirty = true
    }
  }

  /// So many files are being read for this text. The app can be locked or ended before they are here.
  public func expect(_ count: Int, in thread: ThreadId) async throws {
    try await change(thread) { $0.awaited = count }
  }

  /// A file that was read goes to what stands here now, whoever wrote it. It takes no word away. In the same step one
  /// less is awaited.
  public func add(_ file: AttachmentBlock, in thread: ThreadId, beside: Bool? = nil) async throws {
    try await change(thread) {
      if let beside { $0.isBeside = beside }
      $0.text.attachments.append(file)
      $0.awaited = max(0, $0.awaited - 1)
      $0.dirty = true
    }
  }

  /// The daemon answered to `text` with revision `rev`. Text typed since stays dirty, and so does one that the daemon
  /// did not keep, as when there is a password in it: the words of another device then stand beside it.
  public func typed(
    _ text: UnsentText, took rev: Int, isKept: Bool = true, in thread: ThreadId
  ) async throws {
    try await change(thread) {
      $0.baseRev = max(rev, $0.baseRev)
      $0.dirty = !isKept || $0.text != text
    }
  }

  /// The owner chose between the two texts. Either one now stands on what the other device wrote last.
  public func choose(useOther: Bool, in thread: ThreadId) async throws {
    try await change(thread) {
      guard let other = $0.other, let rev = $0.otherRev else { return }
      if useOther { $0.take(other) }
      $0.dirty = !useOther
      $0.baseRev = rev
      ($0.other, $0.otherRev) = (nil, nil)
    }
  }

  /// What was typed is on its way now. The revision and words typed since stay. What another device wrote comes in.
  /// The daemon clears its copy with a message of the same thread; for another one this device puts the empty text.
  func emptyComposer(
    _ thread: ThreadId, of text: UnsentText, isCleared: Bool, _ db: Database
  ) throws {
    var composer = try XinuStore.composer(thread, db)
    guard composer.text.text == text.text, composer.text.attachments == text.attachments else {
      return
    }
    composer.text = ComposerText.empty.text
    composer.dirty = !isCleared
    try putComposer(composer, thread, db)
  }

  /// How many talks have words that were never sent.
  public func unsentTexts() async throws -> Int {
    try await db.read { db in
      try String.fetchAll(db, sql: "SELECT thread_id FROM composer")
        .count { try !XinuStore.composer($0, db).text.isEmpty }
    }
  }

  /// Where the daemon does not have the text yet. Those of a talk that it does not know are left out: it can take none,
  /// and each try would bring it their files again.
  public func threadsWithUnsentText() async throws -> [ThreadId] {
    try await db.read {
      try String.fetchAll(
        $0,
        sql: """
          SELECT thread_id FROM composer WHERE dirty AND thread_id IN (SELECT id FROM threads)
          """)
    }
  }

  private func change(
    _ thread: ThreadId, _ change: @escaping @Sendable (inout ComposerText) -> Void
  ) async throws {
    try await db.write { db in
      let old = try XinuStore.composer(thread, db)
      var new = old
      change(&new)
      if new != old { try putComposer(new, thread, db) }
    }
  }

  func putComposer(_ value: ComposerText, _ thread: String, _ db: Database) throws {
    var value = value
    if value.text.isEmpty { value.isBeside = false }
    if value.text.isEmpty, let other = value.other, let rev = value.otherRev {
      // Nothing here to choose between, and "Keep mine" would empty the text on the other device.
      (value.text, value.baseRev, value.dirty) = (other, rev, false)
      (value.other, value.otherRev) = (nil, nil)
    }
    try db.execute(
      sql: """
        INSERT OR REPLACE INTO composer (thread_id, base_rev, dirty, json, other, other_rev, awaited)
        VALUES (?, ?, ?, sealed(?), sealed(?), ?, ?)
        """,
      arguments: [
        thread, value.baseRev, value.dirty, try encoded(StoredDraft(value)),
        try value.other.map(encoded),
        value.otherRev, value.awaited,
      ])
  }
}

func composer(_ thread: ThreadId, _ db: Database) throws -> ComposerText {
  guard
    let row = try Row.fetchOne(
      db,
      sql: """
        SELECT base_rev, dirty, opened(json) AS json, opened(other) AS other, other_rev, awaited
        FROM composer WHERE thread_id = ?
        """, arguments: [thread])
  else { return .empty }
  let draft = try decoded(StoredDraft.self, row["json"])
  return ComposerText(
    text: draft.words, isBeside: draft.beside == true, baseRev: row["base_rev"],
    dirty: row["dirty"],
    other: try (row["other"] as String?).map { try decoded(UnsentText.self, $0) },
    otherRev: row["other_rev"], awaited: row["awaited"])
}

func state(_ db: Database, _ key: String) throws -> OwnerStateEntry? {
  try String.fetchOne(
    db, sql: "SELECT opened(json) FROM owner_state WHERE key = ?", arguments: [key]
  )
  .map { try decoded(OwnerStateEntry.self, $0) }
}
