import Foundation
import XinuProtocol
import XinuStore

/// The end of a talk in words alone, for a place that has room for little, as a Watch.
public struct Glance: Sendable, Equatable {
  public struct Line: Sendable, Equatable, Identifiable {
    public let id: MessageId
    public let isOwners: Bool
    public let text: String
    /// Of the owner's own words: the id under which they were sent.
    public let op: ClientOpId?
  }

  public let thread: ThreadId
  /// Oldest first.
  public let lines: [Line]
  public let isAtWork: Bool
  /// It waits for something that only the app can do.
  public let needsOwner: Bool

  /// So many events of a talk are read for it.
  static let events = 200
  static let most = 12
}

extension Glance {
  init(_ content: ThreadContent, of thread: ThreadId) {
    self.thread = thread
    lines = Self.lines(content.messages)
    let needs = content.run.map { $0.state == .needsOwner && $0.needs?.isForApp == true } ?? false
    needsOwner = needs || content.cards.contains(where: \.asksOwner)
    isAtWork = !needsOwner && content.run?.isActive == true
  }

  /// From the events as the Mac gives them, oldest first. Each says what changed since the one before.
  init(_ events: [EventFrame], of thread: ThreadId) {
    self.thread = thread
    var messages: [MessageRecord] = []
    var cards: [CardId: CardRecord] = [:]
    var runs: [RunId: RunStateChanged] = [:]
    for event in events {
      switch event.payload {
      case .messageCreated(let new):
        messages.removeAll { $0.id == new.message.id }
        messages.append(new.message)
      case .messageBlock(let change):
        guard let index = messages.firstIndex(where: { $0.id == change.messageId }) else { break }
        while messages[index].blocks.count <= change.blockIndex {
          messages[index].blocks.append(.text(TextBlock(text: "")))
        }
        messages[index].blocks[change.blockIndex] = change.block
      case .cardCreated(let change), .cardUpdated(let change): cards[change.card.id] = change.card
      case .cardSeen(let change): cards[change.card.id] = change.card
      case .approvalRequested(let change): cards[change.card.id] = change.card
      case .runState(let change): runs[change.runId] = change
      case .purgeApplied(let purge): messages.removeAll { purge.refs.contains($0.id) }
      default: break
      }
    }
    lines = Self.lines(messages)
    needsOwner =
      cards.values.contains(where: \.asksOwner)
      || runs.values.contains { $0.state == .needsOwner && $0.needs?.isForApp == true }
    isAtWork = !needsOwner && runs.values.contains { [.queued, .running].contains($0.state) }
  }

  private static func lines(_ messages: [MessageRecord]) -> [Line] {
    messages.compactMap { message in
      guard message.role == .owner || message.role == .bot else { return nil }
      let words = message.blocks.compactMap(words).joined(separator: "\n\n")
      guard !words.isEmpty else { return nil }
      return Line(
        id: message.id, isOwners: message.role == .owner, text: words, op: message.clientOpId)
    }.suffix(most)
  }

  private static func words(_ block: MessageBlock) -> String? {
    switch block {
    case .text(let text): text.text.isEmpty ? nil : text.text
    case .attachment(let file): file.name
    default: nil
    }
  }
}

extension CardRecord {
  /// Open, and answered only in the app.
  fileprivate var asksOwner: Bool {
    guard state == .open else { return false }
    return switch body {
    case .approval, .question, .secretForm, .draft, .challenge, .signIn, .screenHelp: true
    default: false
    }
  }
}

extension Workspace {
  /// The bots in the order of the list, each with the end of its newest talk. Those that the owner hid are not among them.
  public func glances() async throws -> [(bot: BotRecord, talk: Glance?)] {
    let roster = try await roster()
    let shown = roster.bots.filter {
      $0.state == .active && !roster.roster.hidden.contains($0.slug)
    }
    let pinned = roster.roster.pinned.compactMap { slug in shown.first { $0.slug == slug } }
    let others = shown.filter { bot in !pinned.contains { $0.slug == bot.slug } }
    var all: [(bot: BotRecord, talk: Glance?)] = []
    for bot in pinned + others {
      guard let thread = roster.newest(with: bot.slug)?.id else {
        all.append((bot, nil))
        continue
      }
      all.append((bot, Glance(try await store.thread(thread, limit: Glance.most), of: thread)))
    }
    return all
  }
}
