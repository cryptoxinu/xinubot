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
    /// The answer that is being written, when it is read as it comes.
    var running: Running?

    public init(
      messages: [MessageRecord], cards: [CardRecord], runs: [ClientOpId: RunId],
      waiting: [ClientOpId: Date] = [:], isLive: Bool, at: Date, running: Running? = nil
    ) {
      self.messages = messages
      self.cards = cards
      self.runs = runs
      self.waiting = waiting
      self.isLive = isLive
      self.at = at
      self.running = running
    }
  }

  /// Words that a bot is writing now. Only a live talk is read from them, for there the first word matters most. What is
  /// never read of a stored text is not read of them either.
  public struct Running: Sendable, Equatable {
    /// The run that is at work in the talk, if one is.
    public let run: RunId?
    public let messageId: MessageId?
    public let blocks: [Int: String]
    /// Grows whenever an answer is taken back and begins anew.
    public let restarts: Int

    public init(run: RunId?, messageId: MessageId?, blocks: [Int: String], restarts: Int) {
      self.run = run
      self.messageId = messageId
      self.blocks = blocks
      self.restarts = restarts
    }
  }

  /// The daemon cuts a longer block no earlier than here (`pieces` in `runtime/screen.ts`).
  private static let cut = 45_000
  private static func words(in sentences: [String]) -> Int {
    sentences.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count }
  }

  /// A reply that comes later than this after the connection was gone is not read.
  static let longestGap: TimeInterval = 60

  private let device: DeviceId
  private var known: Set<String>?
  private var newest: Millis = 0
  /// How many blocks of a message were read.
  private var blocks: [MessageId: Int] = [:]
  /// How many words were read of a block, by its message and its place there.
  private var words: [String: Int] = [:]
  private var restarts = 0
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
    // What the owner writes on another device meanwhile takes nothing away from the answer that is awaited here.
    let asked = now.messages.last {
      $0.role == .owner && $0.beside != true && ($0.deviceId == nil || $0.deviceId == device)
    }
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

    if let running = now.running, running.restarts != restarts {
      (restarts, words) = (running.restarts, [:])
    }
    var lines: [Line] = []
    let start = now.messages.lastIndex { $0.id == asked.id } ?? 0
    for message in now.messages[start...] where isReply(message, of: run) {
      let done = blocks[message.id, default: 0]
      blocks[message.id] = max(done, message.blocks.count)
      for (at, block) in message.blocks.enumerated().dropFirst(done) {
        guard case .text(let block) = block else { continue }
        let known = words["\(message.id) \(at)", default: 0]
        let sentences = PlainSpeech.sentences(block.text)
        lines += new(rest(sentences, message.id, at), of: message.id)
        // A very long one was written as one block and is stored as several, so what was read of it goes on in the next.
        let over = known - Self.words(in: sentences)
        if over > 0, block.text.utf16.count >= Self.cut {
          let next = "\(message.id) \(at + 1)"
          words[next] = max(words[next, default: 0], over)
        }
      }
    }
    if let running = now.running, running.run == run, let id = running.messageId {
      for (at, text) in running.blocks.sorted(by: { $0.key < $1.key })
      where at >= blocks[id, default: 0] {
        let settled = PlainSpeech.settled(text, isFirst: words["\(id) \(at)"] == nil)
        lines += new(rest(PlainSpeech.sentences(settled), id, at), of: id)
      }
    }
    for card in now.cards where card.runId == run && !known.contains(card.id) {
      known.insert(card.id)
      if card.state == .open { lines += new(CardLine.words(card), of: card.id) }
    }
    // In a live talk the owner is still there, however long it took.
    return isLate && now.running == nil ? [] : lines
  }

  /// The clock runs from the moment when the line went away, whether anything changes in the talk or not.
  private mutating func look(at now: Now) {
    if !now.isLive { lostAt = lostAt ?? now.at }
    if let lostAt, now.at.timeIntervalSince(lostAt) > Self.longestGap { isLate = true }
    if now.isLive { lostAt = nil }
  }

  /// Without the words that were read while the block was written. By words and not by sentences: one of them may have
  /// become longer since.
  private mutating func rest(_ sentences: [String], _ id: MessageId, _ at: Int) -> [String] {
    let place = "\(id) \(at)"
    let known = words[place, default: 0]
    var (count, new) = (0, [String]())
    for sentence in sentences {
      let parts = sentence.split(whereSeparator: \.isWhitespace)
      let left = parts.dropFirst(max(0, known - count))
      count += parts.count
      if left.count == parts.count {
        new.append(sentence)
      } else if !left.isEmpty {
        new.append(left.joined(separator: " "))
      }
    }
    if count > 0 { words[place] = max(known, count) }
    return new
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
