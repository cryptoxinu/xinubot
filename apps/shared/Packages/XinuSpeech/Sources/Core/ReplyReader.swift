import Foundation
import XinuProtocol

/// Says that there is a card, and nothing of what is on it.
public enum CardLine {
  public static func words(_ card: CardRecord) -> [String] {
    switch card.body {
    case .draft: ["There is a draft to check."]
    case .approval: ["An approval is waiting."]
    case .digest: ["There is a digest."]
    case .grantRenewal: ["Permissions need renewing."]
    case .question(let question):
      ["There is a question."] + PlainSpeech.sentences(question.prompt)
    // It only shows how far the work is.
    case .progress: []
    default: ["There is something to check."]
    }
  }
}

/// Decides what of a talk is read aloud: the reply to what the owner said to this very device since the talk was opened.
/// It reads what the daemon has stored, which has looked through it for secrets, and never the words as they are written.
public struct ReplyReader {
  public struct Line: Sendable, Equatable {
    public let text: String
    public let messageId: String

    public init(_ text: String, of messageId: String) {
      (self.text, self.messageId) = (text, messageId)
    }
  }

  /// The talk as it is now, the oldest first.
  public struct Now {
    var messages: [MessageRecord]
    var cards: [CardRecord]
    /// The run that came of each message that was sent from here.
    var runs: [ClientOpId: RunId]
    /// When each message was written that still waits to be sent.
    var waiting: [ClientOpId: Date]
    var isLive: Bool
    var at: Date

    public init(
      messages: [MessageRecord], cards: [CardRecord], runs: [ClientOpId: RunId],
      waiting: [ClientOpId: Date] = [:], isLive: Bool, at: Date
    ) {
      self.messages = messages
      self.cards = cards
      self.runs = runs
      self.waiting = waiting
      self.isLive = isLive
      self.at = at
    }
  }

  /// A reply that comes later than this after the connection was gone is not read.
  static let longestGap: TimeInterval = 60

  private let device: DeviceId
  private var known: Set<String>?
  private var newest: Millis = 0
  /// How many blocks of a message were read.
  private var blocks: [MessageId: Int] = [:]
  private var question: MessageId?
  private var writtenAt: [ClientOpId: Date] = [:]
  /// What is named and not read, as far as this reply has named it.
  private var named: Set<String> = []
  /// When the line went away while a reply was awaited.
  private var lostAt: Date?
  /// The reply came too late, so nothing of it is read.
  private var isLate = false

  public init(device: DeviceId) { self.device = device }

  public mutating func take(_ now: Now) -> [Line] {
    writtenAt.merge(now.waiting) { first, _ in first }
    guard var known = self.known else {
      // What is here when the talk opens was said before.
      self.known = Set(now.messages.map(\.id) + now.cards.map(\.id))
      newest = now.messages.map(\.createdAt).max() ?? 0
      return []
    }
    defer { self.known = known }
    let asked = now.messages.last { $0.role == .owner && $0.beside != true }
    if asked?.id != question {
      (question, lostAt, isLate, named) = (asked?.id, nil, false, [])
      // It waited for a connection, and the owner has long gone on to something else.
      if let op = asked?.clientOpId, let written = writtenAt.removeValue(forKey: op) {
        isLate = now.at.timeIntervalSince(written) > Self.longestGap
      }
    }
    guard let asked, !known.contains(asked.id), asked.createdAt >= newest, isSpokenHere(asked)
    else {
      // Nobody here waits for it, now or later.
      known.formUnion(now.messages.filter { $0.role != .owner }.map(\.id))
      known.formUnion(now.cards.map(\.id))
      return []
    }
    look(at: now)
    guard let run = asked.runId ?? asked.clientOpId.flatMap({ now.runs[$0] }) else { return [] }

    var lines: [Line] = []
    let start = now.messages.lastIndex { $0.id == asked.id } ?? 0
    for message in now.messages[start...] where isReply(message, of: run) {
      let done = blocks[message.id, default: 0]
      blocks[message.id] = max(done, message.blocks.count)
      for case .text(let block) in message.blocks.dropFirst(done) {
        lines += new(PlainSpeech.sentences(block.text), of: message.id)
      }
    }
    for card in now.cards where card.runId == run && !known.contains(card.id) {
      known.insert(card.id)
      if card.state == .open { lines += new(CardLine.words(card), of: card.id) }
    }
    return isLate ? [] : lines
  }

  /// The clock runs from the moment when the line went away, whether anything changes in the talk or not.
  private mutating func look(at now: Now) {
    if !now.isLive { lostAt = lostAt ?? now.at }
    if let lostAt, now.at.timeIntervalSince(lostAt) > Self.longestGap { isLate = true }
    if now.isLive { lostAt = nil }
  }

  private mutating func new(_ sentences: [String], of id: String) -> [Line] {
    sentences.filter { !PlainSpeech.notices.contains($0) || named.insert($0).inserted }
      .map { Line($0, of: id) }
  }

  private func isSpokenHere(_ message: MessageRecord) -> Bool {
    message.deviceId == device
      && message.blocks.contains {
        if case .text(let text) = $0 { text.inputKind == .spoken } else { false }
      }
  }

  /// Not of work that began by itself, and not of an answer beside the work. A message whose record is still on its way
  /// names no run and waits.
  private func isReply(_ message: MessageRecord, of run: RunId) -> Bool {
    message.runId == run && message.role == .bot && message.beside != true
      && message.source != .automation && message.source != .system
  }
}
