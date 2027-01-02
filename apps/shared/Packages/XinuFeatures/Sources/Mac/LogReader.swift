import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Reads the log of what was done from the Mac, the newest first. The Mac gives it from the oldest on, so this looks
/// through it from its end in pieces that grow while they hold little. It is kept nowhere.
@MainActor @Observable
final class LogReader {
  /// Newest first.
  private(set) var sent: [SentItem] = []
  var isEmpty: Bool { entries.isEmpty && sent.isEmpty }
  private(set) var entries: [AuditEntry] = []
  /// The bot of each task, and the card that asked for each act, as far as this device has them.
  private(set) var bots: [RunId: Slug] = [:]
  private(set) var cards: [ActionId: CardRecord] = [:]
  private(set) var isBusy = false
  /// The Mac has answered this question once.
  private(set) var hasLooked = false
  /// Nothing older is left to look at.
  private(set) var isAtTheStart = false
  private(set) var problem: String?
  private let workspace: Workspace

  @ObservationIgnored private var query: String?
  @ObservationIgnored private var kind: String?
  /// Everything above this one was looked at.
  @ObservationIgnored private var low: Int?
  /// Goes up with each new question, so that the answer to an old one changes nothing.
  @ObservationIgnored private var question = 0

  init(workspace: Workspace) { self.workspace = workspace }

  static let enough = 30
  private static let step = (first: 200, most: 12_800, tries: 12)

  /// Begins anew. `words` are looked for in what the Mac wrote down, letter by letter.
  func look(for words: String, kind: String?) async {
    question += 1
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    self.kind = kind
    sent = []
    // The kind stands before the content, so with no words the Mac finds it by itself.
    query =
      kind == "sent"
      ? (words.isEmpty ? nil : String(words.prefix(255)))
      : words.isEmpty ? kind.map { "\($0) {" } : words
    (entries, bots, cards, low, isAtTheStart, problem) = ([], [:], [:], nil, false, nil)
    (isBusy, hasLooked) = (false, false)
    await more()
  }

  var nextSend: Millis? { sent.compactMap(\.undoUntil).min() }

  /// Re-read the pages on screen without clearing the list when a receipt arrives.
  func refreshSent() async {
    guard kind == "sent" else { return }
    let mine = question
    let replacement = LogReader(workspace: workspace)
    await replacement.look(for: query ?? "", kind: "sent")
    while replacement.problem == nil, !replacement.isAtTheStart,
      replacement.sent.count < sent.count, !Task.isCancelled
    {
      let before = replacement.sent.count
      await replacement.more()
      if replacement.sent.count == before { break }
    }
    guard !Task.isCancelled, question == mine else { return }
    problem = replacement.problem
    guard problem == nil else { return }
    sent = replacement.sent
    isAtTheStart = replacement.isAtTheStart
  }

  func more() async {
    guard !isBusy, !isAtTheStart else { return }
    isBusy = true
    let mine = question
    defer { if mine == question { isBusy = false } }
    do {
      if kind == "sent" {
        let page: ErrandsAnswer = try await workspace.load(
          ReadPath.path(
            "/errands",
            [
              "sent": "all", "q": query, "before": sent.last.map { String($0.at) },
              "cursor": sent.last?.id,
            ]))
        guard mine == question else { return }
        guard let rows = page.sent else { throw DaemonError.unreadable }
        let seen = Set(sent.map(\.id))
        sent += rows.filter { !seen.contains($0.id) }
        (isAtTheStart, problem, hasLooked) = (!page.more, nil, true)
        return
      }
      var below = low
      if below == nil { below = (try await workspace.load("/audit/head") as AuditHead).n }
      var (from, size, tries) = (below ?? 0, Self.step.first, 0)
      var found: [AuditEntry] = []
      while from > 0, found.count < Self.enough, tries < Self.step.tries {
        let start = max(0, from - size)
        found += try await read(after: start, upTo: from).reversed()
        (from, size, tries) = (start, min(size * 4, Self.step.most), tries + 1)
        guard mine == question else { return }
      }
      let about = try await workspace.store.doing(
        runs: found.compactMap { $0.said("runId") },
        actions: found.compactMap { $0.said("actionId") })
      guard mine == question else { return }
      entries += found
      bots.merge(about.bots) { $1 }
      cards.merge(about.cards) { $1 }
      (low, isAtTheStart, problem, hasLooked) = (from, from == 0, nil, true)
    } catch is CancellationError {} catch {
      if mine == question { problem = Words.problem(error) }
    }
  }

  /// One piece of the log, oldest first.
  private func read(after start: Int, upTo end: Int) async throws -> [AuditEntry] {
    var (after, found): (Int, [AuditEntry]) = (start, [])
    while true {
      let page: AuditPage = try await workspace.load(
        ReadPath.path("/audit", ["after": String(after), "q": query]))
      found += page.entries.filter { $0.n <= end && (kind == nil || $0.kind == kind) }
      guard page.more, let last = page.entries.last?.n, last < end else { return found }
      after = last
    }
  }
}

extension AuditEntry {
  /// A field of its content that is a text.
  func said(_ name: String) -> String? {
    guard case .object(let fields) = body, case .string(let text)? = fields[name] else {
      return nil
    }
    return text
  }

  func number(_ name: String) -> Int? {
    guard case .object(let fields) = body, case .integer(let number)? = fields[name] else {
      return nil
    }
    return Int(number)
  }

  func list(_ name: String) -> [JSONValue] {
    guard case .object(let fields) = body, case .array(let all)? = fields[name] else { return [] }
    return all
  }

  func has(_ name: String) -> Bool {
    if case .object(let fields) = body { fields[name] != nil } else { false }
  }

  /// The owner had its content removed. That it was there still counts.
  var isRemoved: Bool { has("purged") }
}
