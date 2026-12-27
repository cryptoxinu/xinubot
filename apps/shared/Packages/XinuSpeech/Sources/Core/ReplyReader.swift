import Foundation
import XinuProtocol

/// The sentences of one message, each once, however often its text comes anew.
struct SentenceStream {
  private var said: [String] = []

  mutating func take(_ markdown: String, isWhole: Bool) -> [String] {
    let all = PlainSpeech.sentences(markdown, isWhole: isWhole)
    let new: ArraySlice<String>
    if all.starts(with: said) {
      new = all.dropFirst(said.count)
    } else {
      // The whole text differs from the words that came before it. It goes on after the last one that was heard.
      let known = Set(said)
      new = all.lastIndex(where: known.contains).map { all[($0 + 1)...] } ?? all[...]
    }
    said += new
    return Array(new)
  }
}

/// Says that there is a card, and nothing of what is on it.
public enum CardLine {
  public static func words(_ card: CardRecord) -> [String] {
    switch card.body {
    case .draft: ["There is a draft to check."]
    case .approval: ["An approval is waiting."]
    case .digest: ["There is a digest."]
    case .grantRenewal: ["Permissions need renewing."]
    case .question(let question):
      ["There is a question."] + PlainSpeech.sentences(question.prompt, isWhole: true)
    // It only shows how far the work is.
    case .progress: []
    default: ["There is something to check."]
    }
  }
}

/// Decides what of a talk is read aloud: the reply to what the owner said to this very device since the talk was opened.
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
    var live: (id: MessageId, text: String)?
    var isLive: Bool
    var at: Date

    public init(
      messages: [MessageRecord], cards: [CardRecord], live: (id: MessageId, text: String)?,
      isLive: Bool, at: Date
    ) {
      self.messages = messages
      self.cards = cards
      self.live = live
      self.isLive = isLive
      self.at = at
    }
  }

  /// A reply that comes later than this after the connection was gone is not read.
  static let longestGap: TimeInterval = 60

  private let device: DeviceId
  private var known: Set<String>?
  private var newest: Millis = 0
  private var streams: [MessageId: SentenceStream] = [:]
  private var question: MessageId?
  /// When the line went away while a reply was awaited.
  private var lostAt: Date?
  /// The reply came too late, so nothing of it is read.
  private var isLate = false

  public init(device: DeviceId) { self.device = device }

  /// The owner spoke to this device since the talk was opened. The question about reading aloud comes after that.
  public private(set) var hasSpoken = false

  public mutating func take(_ now: Now) -> [Line] {
    guard var known = self.known else {
      // What is here when the talk opens was said before.
      self.known = Set(
        now.messages.map(\.id) + now.cards.map(\.id) + [now.live?.id].compactMap(\.self))
      newest = now.messages.map(\.createdAt).max() ?? 0
      return []
    }
    defer { self.known = known }
    let asked = now.messages.last { $0.role == .owner && $0.beside != true }
    if asked?.id != question {
      (question, lostAt, isLate) = (asked?.id, nil, false)
    }
    guard let asked, !known.contains(asked.id), asked.createdAt >= newest, isSpokenHere(asked)
    else {
      // Nobody here waits for it, now or later.
      known.formUnion(now.messages.filter { $0.role != .owner }.map(\.id))
      known.formUnion(now.cards.map(\.id))
      if let live = now.live { known.insert(live.id) }
      return []
    }
    hasSpoken = true
    if !now.isLive { lostAt = lostAt ?? now.at }

    var lines: [Line] = []
    let start = now.messages.lastIndex { $0.id == asked.id } ?? 0
    for message in now.messages[start...] where isReply(message) && !known.contains(message.id) {
      lines += read(message.id, Self.text(message), isWhole: true)
      known.insert(message.id)
    }
    if let live = now.live, !known.contains(live.id) {
      lines += read(live.id, live.text, isWhole: false)
    }
    for card in now.cards where !known.contains(card.id) {
      known.insert(card.id)
      guard card.state == .open, card.runId != nil else { continue }
      lines += CardLine.words(card).map { Line($0, of: card.id) }
    }
    guard !lines.isEmpty else { return [] }
    if let lostAt, now.at.timeIntervalSince(lostAt) > Self.longestGap { isLate = true }
    lostAt = nil
    return isLate ? [] : lines
  }

  private mutating func read(_ id: MessageId, _ text: String, isWhole: Bool) -> [Line] {
    streams[id, default: SentenceStream()].take(text, isWhole: isWhole).map { Line($0, of: id) }
  }

  private func isSpokenHere(_ message: MessageRecord) -> Bool {
    message.deviceId == device
      && message.blocks.contains {
        if case .text(let text) = $0 { text.inputKind == .spoken } else { false }
      }
  }

  /// Not of work that began by itself, and not of an answer beside the work.
  private func isReply(_ message: MessageRecord) -> Bool {
    message.role == .bot && message.beside != true && message.source != .automation
      && message.source != .system
  }

  private static func text(_ message: MessageRecord) -> String {
    message.blocks.compactMap { if case .text(let text) = $0 { text.text } else { nil } }
      .joined(separator: "\n\n")
  }
}
