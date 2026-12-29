import Foundation
import Synchronization
import Testing

@testable import XinuWrist

private struct Away: Error {}

/// An iPhone that answers as it is told, or is not there.
private final class FakePhone: PhoneLink {
  struct State {
    var answers: [WristAnswer] = []
    var asks: [WristAsk] = []
    var left: [WristSaying] = []
    var book: WristBook?
    var isNear = true
  }
  let state = Mutex(State())

  func ask(_ ask: WristAsk) async throws -> WristAnswer {
    try state.withLock {
      $0.asks.append(ask)
      guard $0.isNear else { throw Away() }
      if ask == .book {
        guard let book = $0.book else { throw Away() }
        return .book(book)
      }
      guard !$0.answers.isEmpty else { throw Away() }
      return $0.answers.removeFirst()
    }
  }
  func leave(_ saying: WristSaying) async { state.withLock { $0.left.append(saying) } }
}

private final class MemoryShelf: WristShelf {
  let data = Mutex<Data?>(nil)
  func read() -> Data? { data.withLock { $0 } }
  func write(_ new: Data?) throws { data.withLock { $0 = new } }
}

private final class Wrist: WristGuard {
  let worn = Mutex(true)
  let knowsPasscode = Mutex(false)
  func isWorn(asks: Bool) async -> Bool {
    worn.withLock { $0 } || (asks && knowsPasscode.withLock { $0 })
  }
}

/// Every pause is over at once.
private struct QuickClock: Clock {
  typealias Instant = ContinuousClock.Instant
  var now: Instant { .now }
  var minimumResolution: Duration { .nanoseconds(1) }
  func sleep(until deadline: Instant, tolerance: Duration?) async throws {
    try Task.checkCancellation()
    await Task.yield()
  }
}

@MainActor @Suite struct WristTests {
  private let phone = FakePhone()
  private let shelf = MemoryShelf()
  private let wrist = Wrist()
  private let start = Date(timeIntervalSince1970: 1_798_300_000)

  private func model() -> WristModel {
    WristModel(
      link: phone, shelf: shelf, watch: wrist, clock: QuickClock(), now: { [start] in start })
  }

  private func talk(
    _ lines: [WristLine] = [WristLine(id: "msg_1", isOwners: false, text: "Good morning")],
    _ doing: WristTalk.Doing = .nothing
  ) -> WristTalk { WristTalk(thread: "thr_1", lines: lines, doing: doing) }

  private func book(_ talk: WristTalk?, after seconds: Double = 0) -> WristBook {
    WristBook(
      bots: [WristBot(slug: "ada", name: "Ada", talk: talk)], isPaired: true,
      asOf: start.addingTimeInterval(seconds))
  }

  private func opened() async -> WristModel {
    let model = model()
    let first = book(talk())
    phone.state.withLock { $0.book = first }
    await model.appeared()
    return model
  }

  private func until(_ what: String, _ isSo: () -> Bool) async throws {
    for _ in 0..<2000 where !isSo() { await Task.yield() }
    try #require(isSo(), "\(what)")
  }

  // MARK: Who may look

  @Test func aWatchThatIsNotWornShowsAndSaysNothing() async {
    wrist.worn.withLock { $0 = false }
    let model = await opened()
    #expect(model.phase == .notWorn)
    await model.say("Send it", to: "ada")
    #expect(phone.state.withLock { $0.asks }.isEmpty, "it does not even ask")
    #expect(model.waiting.isEmpty && shelf.read() == nil)
  }

  @Test func theLoweredWristCoversItAndEachTimeIsLookedAtAnew() async {
    let model = await opened()
    #expect(model.phase == .open)
    model.covered()
    #expect(model.phase == .covered)
    wrist.worn.withLock { $0 = false }
    await model.appeared()
    #expect(model.phase == .notWorn)
  }

  /// The question of the system lies over the app, which is covered by it and comes back.
  @Test(arguments: [true, false])
  func thePasscodeOpensItOnce(_ comesBackFirst: Bool) async {
    wrist.worn.withLock { $0 = false }
    wrist.knowsPasscode.withLock { $0 = true }
    let model = await opened()
    #expect(model.phase == .notWorn)
    model.covered()
    if comesBackFirst { await model.appeared() }
    await model.unlock()
    if !comesBackFirst { await model.appeared() }
    #expect(model.phase == .open)
    model.covered()
    await model.appeared()
    #expect(model.phase == .notWorn, "the next look is a new one")
  }

  /// The field of the system covers the app while the owner speaks into it.
  @Test func wordsFromTheFieldGoWhenTheAppIsBack() async {
    let model = await opened()
    phone.state.withLock { $0.answers = [.keeps] }
    model.covered()
    await model.say("Buy milk", to: "ada")
    #expect(model.waiting.isEmpty)
    await model.appeared()
    #expect(model.waiting.map(\.saying.words) == ["Buy milk"])
  }

  // MARK: Saying something

  @Test func whatIsSaidStandsInTheTalkAndTheLineSaysWhatBecameOfIt() async throws {
    let model = await opened()
    phone.state.withLock { $0.answers = [.took(thread: "thr_1")] }
    await model.say("  What is next?  ", to: "ada")
    let saying = try #require(model.waiting.first?.saying)
    #expect(saying.words == "What is next?" && saying.thread == "thr_1")
    #expect(model.status(of: "ada") == "At work…")
    let own = WristLine(id: "msg_2", isOwners: true, text: "What is next?", op: saying.op)
    let answer = WristLine(id: "msg_3", isOwners: false, text: "The dentist at three")
    let (working, done) = (talk([own], .atWork), talk([own, answer]))
    phone.state.withLock { $0.answers = [.talk(working), .talk(done)] }
    model.follow("ada")
    try await until("the answer is there") { model.bot("ada")?.talk?.lines.count == 2 }
    #expect(model.waiting.isEmpty && shelf.read() == nil, "it stands in the talk now")
    #expect(model.status(of: "ada") == "Done")
  }

  @Test func whatNeedsTheOwnerIsDoneOnTheIPhone() async {
    let model = await opened()
    model.take(book(talk([], .needsPhone), after: 1))
    #expect(model.status(of: "ada") == "Waiting for you on your iPhone")
  }

  @Test func withoutTheIPhoneTheWordsWaitAndTheSystemCarriesThem() async throws {
    let model = await opened()
    phone.state.withLock { $0.isNear = false }
    await model.say("Buy milk", to: "ada")
    let left = phone.state.withLock { $0.left }
    #expect(left.map(\.words) == ["Buy milk"])
    #expect(left.first?.id == model.waiting.first?.id, "the same id, so it is one message")
    #expect(model.status(of: "ada") == "Goes when your iPhone is near")

    // Another start of the app: they are still there, until the talk has them.
    let next = self.model()
    await next.appeared()
    #expect(next.waiting.map(\.saying.words) == ["Buy milk"])
    let op = try #require(left.first?.op)
    next.take(
      book(talk([WristLine(id: "msg_2", isOwners: true, text: "Buy milk", op: op)]), after: 5))
    #expect(next.waiting.isEmpty && shelf.read() == nil)
  }

  /// The app was ended between the tap and the answer.
  @Test func whatWasOnItsWayGoesWithTheNextStart() async throws {
    let saying = WristSaying(bot: "ada", thread: "thr_1", words: "Buy milk", at: start)
    let old = WristSaying(
      bot: "ada", thread: "thr_1", words: "Long ago",
      at: start.addingTimeInterval(-WristModel.oldest - 1))
    try shelf.write(
      JSONEncoder().encode([
        WaitingWords(saying: old, place: .onWatch), WaitingWords(saying: saying, place: .leaving),
      ]))
    let model = model()
    await model.appeared()
    #expect(phone.state.withLock { $0.left } == [saying])
    #expect(model.waiting.map(\.place) == [.onWatch])
  }

  @Test func whatCannotBeTakenComesBackIntoTheField() async {
    let model = await opened()
    phone.state.withLock { $0.answers = [.cannot(.noTalk)] }
    await model.say("Hello", to: "ada")
    #expect(model.givenBack == "Hello" && model.waiting.isEmpty)
    #expect(model.trouble == "Begin the first talk with this bot on your iPhone.")
    phone.state.withLock { $0.answers = [.keeps] }
    await model.say("Hello", to: "ada")
    #expect(model.givenBack == nil && model.trouble == nil)
    #expect(model.status(of: "ada") == "Goes when your iPhone reaches your Mac")
  }

  /// The iPhone got them later, and there is nowhere to put them.
  @Test func wordsThatTheIPhoneCouldNotSendComeBack() async throws {
    let model = await opened()
    phone.state.withLock { $0.isNear = false }
    await model.say("Buy milk", to: "ada")
    let id = try #require(model.waiting.first?.id)
    let bots = model.book?.bots ?? []
    model.take(
      WristBook(bots: bots, isPaired: true, asOf: start.addingTimeInterval(9), refused: [id]))
    #expect(model.waiting.isEmpty && shelf.read() == nil)
    #expect(model.givenBack == "Buy milk" && model.trouble == WristModel.refused)
  }

  // MARK: The book

  @Test func anUnpairedIPhoneLeavesNothingOnTheWatch() async {
    let model = await opened()
    phone.state.withLock { $0.isNear = false }
    await model.say("Buy milk", to: "ada")
    model.take(.empty(at: start.addingTimeInterval(1)))
    #expect(model.book?.bots.isEmpty == true && model.waiting.isEmpty && shelf.read() == nil)
  }

  @Test func anOlderBookTakesNoPlace() async {
    let model = await opened()
    model.take(book(nil, after: -10))
    #expect(model.bot("ada")?.talk != nil)
  }

  @Test func aBookFitsTheWayAndKeepsTheFirstBots() throws {
    let long = String(repeating: "ß", count: 5000)
    let lines = (0..<40).map { WristLine(id: "msg_\($0)", isOwners: false, text: long) }
    let bots = (0..<30).map { WristBot(slug: "bot\($0)", name: "Bot \($0)", talk: talk(lines)) }
    let fitted = WristBook(bots: bots, isPaired: true, asOf: start).fitted()
    #expect(try JSONEncoder().encode(fitted).count <= WristBook.largest)
    #expect(fitted.bots.count == 30, "every name is there")
    let first = try #require(fitted.bots.first?.talk)
    #expect(first.lines.count == WristBook.lines && first.lines.last?.id == "msg_39")
    #expect(first.lines.allSatisfy { $0.text.count == WristBook.letters + 1 })
    #expect(fitted.bots.last?.talk?.lines.isEmpty == true)
    #expect(fitted.bots.last?.talk?.thread == "thr_1", "one can still be talked with")
  }

  @Test func whatGoesOverTheLinkComesOutAsItWas() throws {
    let saying = WristSaying(bot: "ada", thread: nil, words: "Hi", at: start)
    let asked = try WristWire.pack(WristAsk.say(saying))
    #expect(WristWire.open(WristAsk.self, asked) == .say(saying))
    let answer = try WristWire.pack(WristAnswer.talk(talk()))
    #expect(WristWire.open(WristAnswer.self, answer) == .talk(talk()))
    #expect(WristWire.open(WristAnswer.self, ["xinu": Data("{}".utf8)]) == nil)
    #expect(WristWire.open(WristAnswer.self, [:]) == nil)
  }
}
