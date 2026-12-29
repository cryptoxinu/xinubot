import Foundation
import GRDB
import XinuProtocol

/// Words of the owner that were written in a talk which the daemon does not have. A backup can be older than a talk, and
/// after its restore no talk shows them.
public struct LeftOver: Sendable, Equatable, Identifiable {
  enum Source: Hashable, Sendable {
    /// A message that waits, by its `clientOpId`.
    case message(String)
    case unsent(ThreadId)
  }
  let source: Source
  public let text: UnsentText
  /// Nil for a text that was never sent.
  public let sentAt: Millis?

  public var id: String {
    switch source {
    case .message(let id): "message:\(id)"
    case .unsent(let thread): "unsent:\(thread)"
    }
  }
}

extension UnsentText {
  static let empty = UnsentText(text: "", ranges: [], attachments: [])

  /// This and then what is written already, with the marks moved along.
  public func followed(by later: UnsentText) -> UnsentText {
    let lead = text.isEmpty || later.text.isEmpty ? text : text + "\n"
    let offset = lead.utf16.count
    return UnsentText(
      text: lead + later.text,
      ranges: ranges
        + later.ranges.map {
          TextRange(start: $0.start + offset, end: $0.end + offset, kind: $0.kind, item: $0.item)
        },
      attachments: attachments + later.attachments)
  }

  /// What the owner wrote, out of the blocks that were sent. What came from elsewhere keeps its mark: a block of its own
  /// becomes a span of the one text that the composer has.
  init(_ blocks: [MessageBlock]) {
    self = blocks.reduce(UnsentText.empty) { whole, block in
      switch block {
      case .text(let words):
        whole.followed(by: UnsentText(text: words.text, ranges: words.marked, attachments: []))
      case .attachment(let file):
        whole.followed(by: UnsentText(text: "", ranges: [], attachments: [file]))
      default: whole
      }
    }
  }
}

extension TextBlock {
  /// The spans of its text, and one over all of it when none of it is the owner's own. A kind that this version does not
  /// know is not taken for theirs.
  fileprivate var marked: [XinuProtocol.TextRange] {
    let all: XinuProtocol.TextRange.Kind? =
      switch inputKind {
      case nil, .typed, .spoken: nil
      case .pasted: .pasted
      case .quoted, .unknown: .quoted
      }
    guard let all, !text.isEmpty else { return ranges ?? [] }
    return [XinuProtocol.TextRange(start: 0, end: text.utf16.count, kind: all)]
  }
}

extension Store {
  /// The oldest message first, then the unsent texts. Empty until the daemon has said which talks it has.
  public func observeLeftOvers() -> AsyncStream<[LeftOver]> { stream { try readLeftOvers($0) } }

  public func leftOvers() async throws -> [LeftOver] { try await db.read { try readLeftOvers($0) } }

  /// Puts it in front of what is written in another talk and takes it away here, in one step. Nothing is sent. Whatever
  /// went away meanwhile is not put anywhere. Returns whether it was there.
  @discardableResult
  public func move(_ item: LeftOver, into thread: ThreadId) async throws -> Bool {
    try await db.write { db in
      guard try isHere(item, db) else { return false }
      var composer = try XinuStore.composer(thread, db)
      composer.text = item.text.followed(by: composer.text)
      composer.dirty = true
      try putComposer(composer, thread, db)
      // The files stay, since the field names them now.
      try take(item, db)
      return true
    }
  }

  public func drop(_ item: LeftOver) async throws {
    try await db.write { db in
      guard try isHere(item, db) else { return }
      try take(item, db)
    }
  }

  /// As the owner saw it. A text that another device brought since is not the same any more.
  private func isHere(_ item: LeftOver, _ db: Database) throws -> Bool {
    try readLeftOvers(db).contains(item)
  }

  private func take(_ item: LeftOver, _ db: Database) throws {
    switch item.source {
    case .message(let id): try removeWaiting(where: "client_op_id = ?", [id], db)
    case .unsent(let thread):
      // Where two devices had written, the other text comes up now.
      try emptyComposer(thread, of: item.text, isCleared: true, db)
    }
  }
}

private func readLeftOvers(_ db: Database) throws -> [LeftOver] {
  guard try !XinuStore.link(db).needsSnapshot else { return [] }
  let hasNoTalk = "thread_id NOT IN (SELECT id FROM threads)"
  let messages = try outbox(
    db, where: "kind = 'message' AND state IN ('held', 'refused', 'expired') AND \(hasNoTalk)")
  let threads = try String.fetchAll(
    db, sql: "SELECT thread_id FROM composer WHERE \(hasNoTalk) ORDER BY rowid")
  var left = messages.map {
    LeftOver(source: .message($0.id), text: UnsentText($0.blocks), sentAt: $0.createdAt)
  }
  // A quick question has no talk yet, and its panel still shows it.
  for thread in threads where !QuickQuestion.isOnlyHere(thread) && !Dictated.isPlace(thread) {
    let text = try composer(thread, db).text
    if !text.isEmpty { left.append(LeftOver(source: .unsent(thread), text: text, sentAt: nil)) }
  }
  return left
}
