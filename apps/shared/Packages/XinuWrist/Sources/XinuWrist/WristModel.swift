import Foundation
import Observation

/// The way from the Watch to the iPhone.
public protocol PhoneLink: Sendable {
  /// Throws when the iPhone does not answer now.
  func ask(_ ask: WristAsk) async throws -> WristAnswer
  /// The system hands the words over as soon as the iPhone is near, also when this app is gone by then. Returns false
  /// when the system does not have them. The same words left twice are there once.
  func leave(_ saying: WristSaying) async -> Bool
  /// What the system has not handed over yet stays here.
  func takeBack(_ id: UUID) async
}

/// Where the Watch keeps the words that no iPhone has yet.
public protocol WristShelf: Sendable {
  /// Nil: nothing is there. Throws when it cannot be read now.
  func read() throws -> Data?
  /// Nil: nothing is left of it.
  func write(_ data: Data?) throws
}

/// Whether the one who looks is the owner: the Watch is worn, and was unlocked since it was put on.
public protocol WristGuard: Sendable {
  /// `asks`: it may ask for the passcode. Otherwise it says at once what is so.
  func isWorn(asks: Bool) async -> Bool
}

/// Words that have not come back from the talk yet, or never will by themselves.
public struct WaitingWords: Codable, Sendable, Equatable, Identifiable {
  public enum Place: String, Codable, Sendable {
    /// Said while the app was covered. They go when the owner is seen again.
    case held
    /// On this Watch and nowhere else.
    case leaving
    /// The system of the Watch has them and hands them over as soon as the iPhone is near.
    case onWatch
    /// They go as soon as the iPhone reaches the Mac.
    case onPhone
    /// The Mac has them.
    case onMac
    /// They came to nothing. They stand in their talk until the owner sends them again or deletes them.
    case back
  }
  public var saying: WristSaying
  public var place: Place
  /// Why they are back, in one sentence.
  public var why: String?
  public var id: UUID { saying.id }

  public init(saying: WristSaying, place: Place, why: String? = nil) {
    (self.saying, self.place, self.why) = (saying, place, why)
  }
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
  public var trouble: String? { hasUnkeptWords ? Self.notKept : lastTrouble }
  private var lastTrouble: String?
  private var hasUnkeptWords = false
  /// Words that are being handed over at this moment.
  private var sending: Set<UUID> = []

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
  /// What an earlier start of the app has left is here too. Before that nothing takes its place on the disk.
  @ObservationIgnored private var hasRead = false
  /// The talk whose page is there.
  @ObservationIgnored private var page: String?

  /// Words that nobody has taken for so long do not go by themselves any more.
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
      if waiting.contains(where: { $0.place == .held }) {
        waiting.removeAll { $0.place == .held }
        writeShelf()
      }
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
    readShelf()
    for index in waiting.indices where waiting[index].place == .held {
      waiting[index].place = .leaving
      asked.insert(waiting[index].saying.bot)
    }
    writeShelf()
    await connected()
  }

  /// The way to the iPhone is open, or may be. Everything that it has not confirmed is offered once more.
  public func connected() async {
    await goOn()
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
      (waiting, hasRead, lastTrouble, hasUnkeptWords) = ([], true, nil, false)
      try? shelf.write(nil)
      return
    }
    for refusal in new.refused {
      // One of an earlier try says nothing of the one that is under way.
      guard
        let index = waiting.firstIndex(where: {
          $0.id == refusal.id && $0.saying.at == refusal.at
            && ($0.place == .onWatch || $0.place == .leaving)
        })
      else { continue }
      giveBack(at: index, Self.words(refusal.why))
    }
    for case (let slug, let talk?) in new.bots.map({ ($0.slug, $0.talk) }) {
      began[slug] = nil
      settle(talk)
    }
  }

  private func giveBack(at index: Int, _ why: String) {
    (waiting[index].place, waiting[index].why) = (.back, why)
    writeShelf()
  }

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
    page = slug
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
    page = nil
    following?.cancel()
    following = nil
  }

  /// Quick at first, as most answers are there soon. A notice tells of one that takes longer.
  static let pauses: [Duration] =
    [1, 2, 2, 3, 3, 4].map { .seconds($0) } + Array(repeating: .seconds(5), count: 24)

  /// Returns whether something more is to come.
  private func read(_ slug: String) async -> Bool {
    guard phase == .open else { return false }
    guard let thread = thread(of: slug) else {
      return waiting(for: slug).contains { $0.place != .back }
    }
    // A try that found no way says nothing of the talk, and the next one may find one.
    guard let answer = try? await link.ask(.talk(thread: thread)) else { return true }
    switch answer {
    case .talk(let talk):
      lastTrouble = nil
      put(talk, in: slug)
      // The iPhone is there, so what it has not confirmed can go now.
      await goOn()
      return talk.doing == .atWork || waiting(for: slug).contains { $0.place == .onMac }
    case .cannot(let why):
      lastTrouble = Self.words(why)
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
    lastTrouble = nil
    waiting.removeAll { there.contains($0.saying.op) }
    writeShelf()
  }

  /// The one line below a talk.
  public func status(of slug: String) -> String? {
    if let last = waiting(for: slug).last(where: { $0.place != .back }) {
      switch last.place {
      case .onPhone: return "Goes when your iPhone reaches your Mac"
      case .onMac: return "At work…"
      case .held, .leaving, .onWatch, .back:
        return sending.contains(last.id) ? "Sending…" : "Goes when your iPhone is near"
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
    // The field of the system lies over the app, so most words come while it is covered.
    guard !words.isEmpty, phase != .notWorn else { return }
    lastTrouble = nil
    let saying = WristSaying(bot: slug, thread: thread(of: slug), words: words, at: now())
    let isOpen = phase == .open
    waiting.append(WaitingWords(saying: saying, place: isOpen ? .leaving : .held))
    let isKept = writeShelf()
    if !isOpen {
      // The system field covers the app. A full disk cannot stand in for the wrist check.
      let mine = visit
      guard !isKept, await watch.isWorn(asks: false), visit == mine,
        let index = waiting.firstIndex(where: { $0.id == saying.id && $0.place == .held })
      else { return }
      waiting[index].place = .leaving
    }
    asked.insert(slug)
    await send(saying)
    if !isKept { writeShelf() }
  }
  static let notKept = "Your Watch has no room for this. Leave the app open until it is sent."

  /// The owner wants words to go once more that came to nothing: to the same bot, and as the same message.
  public func again(_ id: UUID) async {
    guard phase == .open,
      let index = waiting.firstIndex(where: { $0.id == id && $0.place == .back })
    else { return }
    let old = waiting[index].saying
    let saying = WristSaying(
      id: id, bot: old.bot, thread: old.thread ?? thread(of: old.bot), words: old.words, at: now())
    waiting[index] = WaitingWords(saying: saying, place: .leaving)
    lastTrouble = nil
    asked.insert(old.bot)
    writeShelf()
    await send(saying)
  }

  /// The owner does not want them any more.
  public func delete(_ id: UUID) async {
    guard place(of: id) == .back else { return }
    waiting.removeAll { $0.id == id }
    writeShelf()
    await link.takeBack(id)
  }

  private func send(_ saying: WristSaying) async {
    guard sending.insert(saying.id).inserted else { return }
    defer { sending.remove(saying.id) }
    switch try? await link.ask(.say(saying)) {
    case .took(let thread):
      began[saying.bot] = thread
      move(saying, to: .onMac)
      if page == saying.bot { follow(saying.bot) }
    case .keeps: move(saying, to: .onPhone)
    case .cannot(let why):
      guard let index = waiting.firstIndex(where: { $0.id == saying.id }) else { return }
      giveBack(at: index, Self.words(why))
    case .book, .talk, nil:
      // It may have arrived all the same. The id makes one message of both.
      if await link.leave(saying) { move(saying, to: .onWatch) }
    }
  }

  /// Until the iPhone has said that it has them, they are offered again under the same id, in the order in which they were
  /// said. That the system took them is not enough: it says nothing of what became of them.
  private func goOn() async {
    for id in waiting.map(\.id) {
      guard let words = waiting.first(where: { $0.id == id }),
        words.place == .leaving || words.place == .onWatch
      else { continue }
      await send(words.saying)
    }
  }

  private func place(of id: UUID) -> WaitingWords.Place? { waiting.first { $0.id == id }?.place }

  private func move(_ saying: WristSaying, to place: WaitingWords.Place) {
    guard let index = waiting.firstIndex(where: { $0.id == saying.id }) else { return }
    waiting[index].place = place
    writeShelf()
  }

  static func words(_ why: WristAnswer.Trouble) -> String {
    switch why {
    case .notPaired: "Your iPhone is not paired with your Mac yet."
    case .phoneIsLocked: "Unlock your iPhone once to see this."
    case .noTalk: "Begin the first talk with this bot on your iPhone."
    case .noMac: "Your Mac cannot be reached now."
    case .tooLong: "This is too long for one message."
    case .notTaken: "Your Mac did not take this. Your iPhone shows why."
    }
  }

  // MARK: The shelf

  /// Puts what an earlier start of the app has left before what was said since.
  private func readShelf() {
    guard !hasRead else { return }
    let data: Data?
    do { data = try shelf.read() } catch { return }
    hasRead = true
    let kept = data.flatMap { try? JSONDecoder().decode([WaitingWords].self, from: $0) } ?? []
    let limit = now().addingTimeInterval(-Self.oldest)
    waiting =
      kept.compactMap { words in
        let isOld = words.saying.at <= limit
        switch words.place {
        case .back: return words
        // The iPhone or the Mac answers for them.
        case .onPhone, .onMac: return isOld ? nil : words
        // Who said it was not looked at again before the app ended.
        case .held: return WaitingWords(saying: words.saying, place: .back, why: Self.notSent)
        case .leaving, .onWatch:
          return isOld
            ? WaitingWords(saying: words.saying, place: .back, why: Self.notSent) : words
        }
      } + waiting
  }
  static let notSent = "This was not sent."

  /// Returns whether the disk has all of it.
  @discardableResult
  private func writeShelf() -> Bool {
    readShelf()
    // Keep the warning until the Watch has a copy or the phone confirms receipt.
    let needsCopy = waiting.contains { $0.place != .onPhone && $0.place != .onMac }
    guard hasRead else {
      hasUnkeptWords = needsCopy
      return false
    }
    do {
      try shelf.write(waiting.isEmpty ? nil : JSONEncoder().encode(waiting))
      hasUnkeptWords = false
      return true
    } catch {
      hasUnkeptWords = needsCopy
      return false
    }
  }
}
