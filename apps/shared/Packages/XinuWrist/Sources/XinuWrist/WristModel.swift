import Foundation
import Observation

/// The way from the Watch to the iPhone.
public protocol PhoneLink: Sendable {
  /// Throws when the iPhone does not answer now.
  func ask(_ ask: WristAsk) async throws -> WristAnswer
  /// The system hands the words over as soon as the iPhone is near, also when this app is gone by then.
  func leave(_ saying: WristSaying) async
}

/// Where the Watch keeps the words that no iPhone has yet.
public protocol WristShelf: Sendable {
  func read() -> Data?
  /// Nil: nothing is left of it.
  func write(_ data: Data?) throws
}

/// Whether the one who looks is the owner: the Watch is worn, and was unlocked since it was put on.
public protocol WristGuard: Sendable {
  /// `asks`: it may ask for the passcode. Otherwise it says at once what is so.
  func isWorn(asks: Bool) async -> Bool
}

/// Words that have not come back from the talk yet.
public struct WaitingWords: Codable, Sendable, Equatable, Identifiable {
  public enum Place: String, Codable, Sendable {
    /// On their way, or this app ended while they were.
    case leaving
    /// They go as soon as the iPhone is near.
    case onWatch
    /// They go as soon as the iPhone reaches the Mac.
    case onPhone
    /// The Mac has them.
    case onMac
  }
  public let saying: WristSaying
  public var place: Place
  public var id: UUID { saying.id }
}

/// The app of the Watch without its pages. Nothing of it can be seen or said before the Watch is worn and unlocked.
@MainActor @Observable
public final class WristModel {
  public enum Phase: Sendable, Equatable {
    /// Nobody may look, or it is not known yet.
    case covered
    /// The Watch is not worn or has no passcode, so nobody can tell whose arm it is on.
    case notWorn
    case open
  }

  public private(set) var phase = Phase.covered
  public private(set) var book: WristBook?
  public private(set) var waiting: [WaitingWords] = []
  /// Why the last thing did not work, in one sentence.
  public private(set) var trouble: String?
  /// Words that could not be taken, to be sent again by the owner.
  public private(set) var givenBack: String?

  @ObservationIgnored private let link: any PhoneLink
  @ObservationIgnored private let shelf: any WristShelf
  @ObservationIgnored private let watch: any WristGuard
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  @ObservationIgnored private var following: Task<Void, Never>?
  /// Counts the times that the app was covered, so that an answer from before does not open it.
  @ObservationIgnored private var visit = 0
  @ObservationIgnored private var isInFront = false
  /// The question for the passcode covers the app itself. This is when it was answered.
  @ObservationIgnored private var unlockedAt: Date?
  /// Said while the app was covered, as the field of the system lies over it.
  @ObservationIgnored private var held: [(words: String, bot: String)] = []

  /// Words that nobody has taken for so long are of no use any more.
  static let oldest: TimeInterval = 3 * 24 * 60 * 60

  public init(
    link: any PhoneLink, shelf: any WristShelf, watch: any WristGuard,
    clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.link = link
    self.shelf = shelf
    self.watch = watch
    self.clock = clock
    self.now = now
  }

  // MARK: Who looks

  /// The app is in front of somebody.
  public func appeared() async {
    isInFront = true
    let mine = visit
    let wasJustUnlocked = unlockedAt.map { now().timeIntervalSince($0) < Self.justNow } ?? false
    unlockedAt = nil
    var isWorn = wasJustUnlocked
    if !isWorn { isWorn = await watch.isWorn(asks: false) }
    guard mine == visit else { return }
    guard isWorn else {
      phase = .notWorn
      held = []
      return
    }
    await open()
  }
  static let justNow: TimeInterval = 10

  /// The owner wants to say the passcode here.
  public func unlock() async {
    guard await watch.isWorn(asks: true) else { return }
    guard isInFront else {
      unlockedAt = now()
      return
    }
    await open()
  }

  private func open() async {
    guard phase != .open else { return }
    phase = .open
    if waiting.isEmpty { readShelf() }
    await goOn()
    let said = held
    held = []
    for (words, bot) in said { await say(words, to: bot) }
    await refresh()
  }

  /// The wrist went down, or the app is not in front any more.
  public func covered() {
    visit += 1
    isInFront = false
    phase = .covered
    asked = []
    following?.cancel()
    following = nil
  }

  // MARK: What the iPhone says

  /// A book of the iPhone, also one that came while nobody looked. An older one never takes the place of a newer.
  public func take(_ new: WristBook) {
    if let book, new.asOf < book.asOf { return }
    book = new
    if !new.isPaired {
      waiting = []
      (trouble, givenBack) = (nil, nil)
      try? shelf.write(nil)
      return
    }
    giveBack(new.refused)
    for case (let slug, let talk?) in new.bots.map({ ($0.slug, $0.talk) }) {
      began[slug] = nil
      settle(talk)
    }
  }

  private func giveBack(_ refused: [UUID]) {
    guard let words = waiting.last(where: { refused.contains($0.id) })?.saying.words else { return }
    waiting.removeAll { refused.contains($0.id) }
    (trouble, givenBack) = (Self.refused, words)
    writeShelf()
  }
  static let refused = "Your iPhone could not send this. Say it again."

  public func refresh() async {
    guard let answer = try? await link.ask(.book), case .book(let book) = answer else { return }
    take(book)
  }

  public func bot(_ slug: String) -> WristBot? { book?.bots.first { $0.slug == slug } }

  public func waiting(for bot: String) -> [WaitingWords] {
    waiting.filter { $0.saying.bot == bot }
  }

  // MARK: One talk

  /// The page of a talk is there: reads it, and again for as long as the bot is at work on it.
  public func follow(_ slug: String) {
    following?.cancel()
    following = Task { [weak self] in
      for pause in Self.pauses {
        guard let self, await self.read(slug), !Task.isCancelled else { return }
        try? await self.clock.sleep(for: pause)
        if Task.isCancelled { return }
      }
    }
  }

  public func left() {
    following?.cancel()
    following = nil
  }

  /// Quick at first, as most answers are there soon. A notice tells of one that takes longer.
  static let pauses: [Duration] =
    [1, 2, 2, 3, 3, 4].map { .seconds($0) } + Array(repeating: .seconds(5), count: 24)

  /// Returns whether something more is to come.
  private func read(_ slug: String) async -> Bool {
    guard phase == .open else { return false }
    guard let thread = thread(of: slug) else { return !waiting(for: slug).isEmpty }
    // A try that found no way says nothing of the talk, and the next one may find one.
    guard let answer = try? await link.ask(.talk(thread: thread)) else { return true }
    switch answer {
    case .talk(let talk):
      trouble = nil
      put(talk, in: slug)
      return talk.doing == .atWork || waiting(for: slug).contains { $0.place == .onMac }
    case .cannot(let why):
      trouble = Self.words(why)
      return why == .noMac
    default: return false
    }
  }

  /// The newest talk with a bot. One that began with words from this wrist may not be in the book yet.
  private func thread(of slug: String) -> String? { began[slug] ?? bot(slug)?.talk?.thread }
  @ObservationIgnored private var began: [String: String] = [:]
  /// The bots to which something was said since the app came to the front.
  private var asked: Set<String> = []

  private func put(_ talk: WristTalk, in slug: String) {
    guard let index = book?.bots.firstIndex(where: { $0.slug == slug }) else { return }
    book?.bots[index].talk = talk.short
    settle(talk)
  }

  /// Words that stand in the talk wait no more.
  private func settle(_ talk: WristTalk) {
    let there = Set(talk.lines.compactMap(\.op))
    guard waiting.contains(where: { there.contains($0.saying.op) }) else { return }
    waiting.removeAll { there.contains($0.saying.op) }
    writeShelf()
  }

  /// The one line below a talk.
  public func status(of slug: String) -> String? {
    if let last = waiting(for: slug).last {
      switch last.place {
      case .leaving: return "Sending…"
      case .onWatch: return "Goes when your iPhone is near"
      case .onPhone: return "Goes when your iPhone reaches your Mac"
      case .onMac: return "At work…"
      }
    }
    guard let talk = bot(slug)?.talk else { return nil }
    switch talk.doing {
    case .needsPhone: return "Waiting for you on your iPhone"
    case .atWork: return "At work…"
    case .nothing: return asked.contains(slug) ? "Done" : nil
    }
  }

  // MARK: Saying something

  /// The words are on the Watch before anything is sent, so they are lost neither without the iPhone nor when the app ends.
  public func say(_ words: String, to slug: String) async {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { return }
    guard phase == .open else {
      if phase == .covered { held.append((words, slug)) }
      return
    }
    (trouble, givenBack) = (nil, nil)
    let saying = WristSaying(bot: slug, thread: thread(of: slug), words: words, at: now())
    waiting.append(WaitingWords(saying: saying, place: .leaving))
    asked.insert(slug)
    writeShelf()
    await send(saying)
  }

  private func send(_ saying: WristSaying) async {
    let answer: WristAnswer
    do { answer = try await link.ask(.say(saying)) } catch {
      // It may have arrived all the same. The id makes one message of both.
      await link.leave(saying)
      move(saying, to: .onWatch)
      return
    }
    switch answer {
    case .took(let thread):
      began[saying.bot] = thread
      move(saying, to: .onMac)
      follow(saying.bot)
    case .keeps: move(saying, to: .onPhone)
    case .cannot(let why):
      waiting.removeAll { $0.id == saying.id }
      writeShelf()
      trouble = Self.words(why)
      givenBack = saying.words
    case .book, .talk:
      await link.leave(saying)
      move(saying, to: .onWatch)
    }
  }

  /// What the app was sending when it ended. The system has what it was given before, and nothing goes twice.
  private func goOn() async {
    for words in waiting where words.place == .leaving {
      await link.leave(words.saying)
      move(words.saying, to: .onWatch)
    }
  }

  private func move(_ saying: WristSaying, to place: WaitingWords.Place) {
    guard let index = waiting.firstIndex(where: { $0.id == saying.id }) else { return }
    waiting[index].place = place
    writeShelf()
  }

  /// The owner has the words in the field again.
  public func tookBack() { givenBack = nil }

  static func words(_ why: WristAnswer.Trouble) -> String {
    switch why {
    case .notPaired: "Your iPhone is not paired with your Mac yet."
    case .phoneIsLocked: "Unlock your iPhone once to see this."
    case .noTalk: "Begin the first talk with this bot on your iPhone."
    case .noMac: "Your Mac cannot be reached now."
    case .tooLong: "This is too long for one message."
    }
  }

  // MARK: The shelf

  private func readShelf() {
    guard let data = shelf.read(),
      let kept = try? JSONDecoder().decode([WaitingWords].self, from: data)
    else { return }
    let limit = now().addingTimeInterval(-Self.oldest)
    waiting = kept.filter { $0.saying.at > limit }
  }

  private func writeShelf() {
    try? shelf.write(waiting.isEmpty ? nil : try? JSONEncoder().encode(waiting))
  }
}
