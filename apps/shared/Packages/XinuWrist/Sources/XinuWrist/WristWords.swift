import Foundation

/// One thing that was said in a talk, as the Watch shows it.
public struct WristLine: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  /// Said by the owner. All others are said by the bot.
  public let isOwners: Bool
  public let text: String
  /// Of the owner's own words: the id under which they were sent.
  public let op: String?

  public init(id: String, isOwners: Bool, text: String, op: String? = nil) {
    (self.id, self.isOwners, self.text, self.op) = (id, isOwners, text, op)
  }
}

/// The end of a talk.
public struct WristTalk: Codable, Sendable, Equatable {
  public enum Doing: String, Codable, Sendable {
    case nothing, atWork
    /// It waits for something that is only done on the iPhone, such as an approval.
    case needsPhone
  }

  public let thread: String
  /// Oldest first.
  public var lines: [WristLine]
  public let doing: Doing

  public init(thread: String, lines: [WristLine], doing: Doing) {
    (self.thread, self.lines, self.doing) = (thread, lines, doing)
  }
}

public struct WristBot: Codable, Sendable, Equatable, Identifiable {
  public let slug: String
  public let name: String
  /// Nil while nobody has talked with it.
  public var talk: WristTalk?
  public var id: String { slug }

  public init(slug: String, name: String, talk: WristTalk?) {
    (self.slug, self.name, self.talk) = (slug, name, talk)
  }
}

/// All that the Watch holds of the owner's bots. An empty one takes the place of the last when the iPhone is unpaired.
public struct WristBook: Codable, Sendable, Equatable {
  public var bots: [WristBot]
  public let isPaired: Bool
  public let asOf: Date
  /// Words that the iPhone got, and could neither send nor keep. The owner hears it and has them back.
  public let refused: [WristRefusal]

  public init(bots: [WristBot], isPaired: Bool, asOf: Date, refused: [WristRefusal] = []) {
    (self.bots, self.isPaired, self.asOf, self.refused) = (bots, isPaired, asOf, refused)
  }

  public static func empty(at now: Date) -> WristBook {
    WristBook(bots: [], isPaired: false, asOf: now)
  }

  /// So many lines of a talk and so many letters of a line are kept.
  public static let lines = 8
  public static let letters = 600
  /// The system takes 65,536 bytes at once, with what it adds itself.
  public static let largest = 48 * 1024

  /// The same without what is too much for the way to the Watch. The words of the last bots go first, their names stay.
  public func fitted(to limit: Int = largest) -> WristBook {
    var book = self
    for index in book.bots.indices { book.bots[index].talk = book.bots[index].talk?.short }
    while book.size > limit,
      let last = book.bots.lastIndex(where: { $0.talk?.lines.isEmpty == false })
    {
      book.bots[last].talk?.lines = []
    }
    while book.size > limit, !book.bots.isEmpty { book.bots.removeLast() }
    return book
  }

  private var size: Int { (try? JSONEncoder().encode(self).count) ?? 0 }
}

/// One try that came to nothing on the iPhone. The same words can be sent again, and are not meant by it then.
public struct WristRefusal: Codable, Sendable, Equatable {
  public let id: UUID
  /// `WristSaying.at` of that try.
  public let at: Date
  public let why: WristAnswer.Trouble

  public init(_ saying: WristSaying, _ why: WristAnswer.Trouble) {
    (id, at, self.why) = (saying.id, saying.at, why)
  }
}

extension WristTalk {
  public var short: WristTalk {
    let kept = lines.suffix(WristBook.lines).map { line in
      line.text.count <= WristBook.letters
        ? line
        : WristLine(
          id: line.id, isOwners: line.isOwners, text: "\(line.text.prefix(WristBook.letters))…",
          op: line.op)
    }
    return WristTalk(thread: thread, lines: Array(kept), doing: doing)
  }
}

/// Words that the owner said or typed on the Watch.
public struct WristSaying: Codable, Sendable, Equatable, Identifiable {
  /// The same at every try, so the bot hears them once.
  public let id: UUID
  public let bot: String
  /// Nil: a new talk begins with them.
  public let thread: String?
  public let words: String
  public let at: Date

  public init(id: UUID = UUID(), bot: String, thread: String?, words: String, at: Date) {
    (self.id, self.bot, self.thread) = (id, bot, thread)
    (self.words, self.at) = (words, at)
  }

  /// As the Mac writes it in the message.
  public var op: String { id.uuidString.lowercased() }
}

/// What the Watch asks of the iPhone.
public enum WristAsk: Codable, Sendable, Equatable {
  case book
  case talk(thread: String)
  case say(WristSaying)
}

public enum WristAnswer: Codable, Sendable, Equatable {
  case book(WristBook)
  case talk(WristTalk)
  /// The Mac has the words. The talk that they stand in.
  case took(thread: String)
  /// The Mac was not reached. The iPhone has the words and sends them as soon as it can.
  case keeps
  case cannot(Trouble)

  public enum Trouble: String, Codable, Sendable {
    case notPaired
    /// Nothing that is kept on the iPhone can be read before it is unlocked.
    case phoneIsLocked
    /// There is no talk with this bot yet, and none could be begun.
    case noTalk
    case noMac
    case tooLong
    /// The Mac was asked and did not take it.
    case notTaken
  }
}

/// The one key under which all of it goes over the link of the system.
public enum WristWire {
  public static let key = "xinu"

  public static func pack(_ value: some Encodable) throws -> [String: Any] {
    [key: try JSONEncoder().encode(value)]
  }

  /// Nil for what another version of the app has sent and this one cannot read.
  public static func open<Value: Decodable>(_ type: Value.Type, _ fields: [String: Any]) -> Value? {
    (fields[key] as? Data).flatMap { try? JSONDecoder().decode(type, from: $0) }
  }
}
