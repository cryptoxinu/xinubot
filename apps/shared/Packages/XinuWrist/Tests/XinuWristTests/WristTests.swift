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
    /// The link of the system is open, so it takes what is left.
    var isLinked = true
    var takenBack: [UUID] = []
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
  func leave(_ saying: WristSaying) async -> Bool {
    state.withLock {
      guard $0.isLinked else { return false }
      if !$0.left.contains(saying) { $0.left.append(saying) }
      return true
    }
  }
  func takeBack(_ id: UUID) async { state.withLock { $0.takenBack.append(id) } }
  /// Every word that was said to it, once for each try.
  var said: [WristSaying] {
    state.withLock { $0.asks.compactMap { if case .say(let saying) = $0 { saying } else { nil } } }
  }
}

private final class MemoryShelf: WristShelf {
  let data = Mutex<Data?>(nil)
  let isFull = Mutex(false)
  let isShut = Mutex(false)
  func read() throws -> Data? {
    if isShut.withLock({ $0 }) { throw Away() }
    return data.withLock { $0 }
  }
  func write(_ new: Data?) throws {
    if new != nil, isFull.withLock({ $0 }) { throw Away() }
    data.withLock { $0 = new }
  }
  var words: [WaitingWords] {
    data.withLock { $0 }.flatMap { try? JSONDecoder().decode([WaitingWords].self, from: $0) } ?? []
  }
}

private final class Wrist: WristGuard {
  let worn = Mutex(true)
  let knowsPasscode = Mutex(false)
  func isWorn(asks: Bool) async -> Bool {
    worn.withLock { $0 } || (asks && knowsPasscode.withLock { $0 })
  }
}

private final class Later: Sendable {
  private let passed = Mutex(0.0)
  var seconds: Double {
    get { passed.withLock { $0 } }
    set { passed.withLock { $0 = newValue } }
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
  /// So many seconds later than the start it is.
  private let clock = Later()

  private func model() -> WristModel {
    WristModel(
      link: phone, shelf: shelf, watch: wrist, clock: QuickClock(),
      now: { [start, clock] in start.addingTimeInterval(clock.seconds) })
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
    #expect(model.waiting.isEmpty && shelf.words.isEmpty)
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
    #expect(phone.said.isEmpty, "nobody has looked at who it was yet")
    #expect(shelf.words.map(\.place) == [.held], "but it is on the disk")
    await model.appeared()
    #expect(phone.said.map(\.words) == ["Buy milk"])
    #expect(model.waiting.map(\.place) == [.onPhone])
  }

  @Test func coveredWithAFullDiskChecksTheWristAndTriesToDeliver() async throws {
    let model = await opened()
    shelf.isFull.withLock { $0 = true }
    phone.state.withLock {
      $0.isNear = false
      $0.isLinked = false
    }
    model.covered()
    await model.say("Buy milk", to: "ada")
    #expect(model.trouble == WristModel.notKept)
    #expect(model.phase == .covered)
    let first = try #require(phone.said.first)
    await model.appeared()
    #expect(model.trouble == WristModel.notKept)
    #expect(phone.said.map(\.id) == [first.id, first.id])
    phone.state.withLock {
      $0.isNear = true
      $0.answers = [.keeps]
    }
    await model.connected()
    #expect(model.waiting.first?.place == .onPhone)
    #expect(model.trouble == nil)
  }

  @Test func aFullDiskDoesNotTakeThePlaceOfWristDetection() async {
    let model = await opened()
    model.covered()
    shelf.isFull.withLock { $0 = true }
    wrist.worn.withLock { $0 = false }
    await model.say("Buy milk", to: "ada")
    #expect(model.trouble == WristModel.notKept)
    #expect(phone.said.isEmpty)
  }

  @Test func wordsFromTheFieldAreGoneWhenTheWatchIsNotWornAnyMore() async {
    let model = await opened()
    model.covered()
    await model.say("Open the door", to: "ada")
    wrist.worn.withLock { $0 = false }
    await model.appeared()
    #expect(model.waiting.isEmpty && shelf.words.isEmpty && phone.said.isEmpty)
  }

  /// The app was ended behind the field. Who had spoken was not looked at again, so the owner is asked.
  @Test func wordsFromTheFieldOutliveTheAppAndGoByATap() async throws {
    let model = await opened()
    model.covered()
    await model.say("Buy milk", to: "ada")
    let next = self.model()
    await next.appeared()
    #expect(phone.said.isEmpty)
    let back = try #require(next.waiting(for: "ada").first)
    #expect(back.place == .back && back.why == WristModel.notSent)
    phone.state.withLock { $0.answers = [.keeps] }
    await next.again(back.id)
    #expect(phone.said.map(\.words) == ["Buy milk"])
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
    #expect(model.waiting.isEmpty && shelf.words.isEmpty, "it stands in the talk now")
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
    #expect(next.waiting.isEmpty && shelf.words.isEmpty)
  }

  /// The first seconds after the start: the system takes nothing yet.
  @Test func wordsBeforeTheLinkIsOpenAreNotCalledHandedOver() async throws {
    let model = await opened()
    phone.state.withLock { ($0.isNear, $0.isLinked) = (false, false) }
    await model.say("Buy milk", to: "ada")
    #expect(phone.state.withLock { $0.left }.isEmpty)
    #expect(shelf.words.map(\.place) == [.leaving], "nobody else has them")

    // The app is ended before the link opens. The next start offers them again, as the same message.
    let next = self.model()
    await next.appeared()
    #expect(next.waiting.map(\.place) == [.leaving])
    phone.state.withLock { $0.isLinked = true }
    await next.connected()
    let id = try #require(model.waiting.first?.id)
    #expect(phone.state.withLock { $0.left.map(\.id) } == [id])
    #expect(next.waiting.map(\.place) == [.onWatch])
  }

  /// That the system took them is no word of the iPhone.
  @Test func theyAreOfferedUntilTheIPhoneHasThem() async throws {
    let model = await opened()
    phone.state.withLock { $0.isNear = false }
    await model.say("Buy milk", to: "ada")
    await model.say("And bread", to: "ada")
    phone.state.withLock { ($0.isNear, $0.answers) = (true, [.keeps, .keeps]) }
    await model.connected()
    #expect(phone.said.map(\.words) == ["Buy milk", "And bread", "Buy milk", "And bread"])
    #expect(Set(phone.said.map(\.id)).count == 2)
    #expect(model.waiting.map(\.place) == [.onPhone, .onPhone])
    await model.connected()
    #expect(phone.said.count == 4, "the iPhone has them")
  }

  @Test func aFullDiskIsSaidAndCostsNoWord() async throws {
    let model = await opened()
    shelf.isFull.withLock { $0 = true }
    phone.state.withLock { ($0.isNear, $0.isLinked) = (false, false) }
    await model.say("Buy milk", to: "ada")
    #expect(model.trouble == WristModel.notKept)
    #expect(model.waiting.map(\.saying.words) == ["Buy milk"])
    shelf.isFull.withLock { $0 = false }
    phone.state.withLock { ($0.isNear, $0.isLinked, $0.answers) = (true, true, [.keeps]) }
    await model.connected()
    #expect(shelf.words.map(\.place) == [.onPhone])
  }

  @Test func whatCannotBeReadNowIsNotWrittenOver() async throws {
    let saying = WristSaying(bot: "ada", thread: "thr_1", words: "Buy milk", at: start)
    try shelf.write(JSONEncoder().encode([WaitingWords(saying: saying, place: .onWatch)]))
    shelf.isShut.withLock { $0 = true }
    phone.state.withLock { $0.isNear = false }
    let model = model()
    await model.appeared()
    await model.say("And bread", to: "ada")
    #expect(shelf.words.map(\.saying.words) == ["Buy milk"])
    shelf.isShut.withLock { $0 = false }
    await model.say("And eggs", to: "ada")
    #expect(shelf.words.map(\.saying.words) == ["Buy milk", "And bread", "And eggs"])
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
    #expect(model.waiting.map(\.place) == [.back, .onWatch], "the old one asks the owner first")
  }

  /// Each stands in its own talk, and goes again to its own bot as the same message.
  @Test func whatCannotBeTakenStaysInItsTalkUntilTheOwnerDecides() async throws {
    let model = await opened()
    phone.state.withLock { $0.answers = [.cannot(.noTalk), .cannot(.tooLong), .cannot(.notTaken)] }
    await model.say("Hello", to: "bert")
    await model.say("Buy milk", to: "ada")
    await model.say("And bread", to: "ada")
    let (hello, mine) = (model.waiting(for: "bert"), model.waiting(for: "ada"))
    #expect(hello.map(\.why) == ["Begin the first talk with this bot on your iPhone."])
    #expect(mine.map(\.saying.words) == ["Buy milk", "And bread"])
    #expect(mine.first?.why == "This is too long for one message.")
    #expect(model.waiting.allSatisfy { $0.place == .back } && shelf.words == model.waiting)
    let next = self.model()
    await next.appeared()
    #expect(phone.said.count == 3, "none of them goes by itself")

    phone.state.withLock { $0.answers = [.keeps] }
    let first = try #require(hello.first)
    await next.again(first.id)
    #expect(phone.said.last?.bot == "bert" && phone.said.last?.id == first.id)
    #expect(next.status(of: "bert") == "Goes when your iPhone reaches your Mac")
    let milk = try #require(mine.first)
    await next.delete(milk.id)
    #expect(next.waiting(for: "ada").map(\.saying.words) == ["And bread"])
    #expect(phone.state.withLock { $0.takenBack } == [milk.id])
  }

  /// The iPhone got them later, and there is nowhere to put them.
  @Test func wordsThatTheIPhoneCouldNotSendComeBack() async throws {
    let model = await opened()
    phone.state.withLock { $0.isNear = false }
    await model.say("Buy milk", to: "ada")
    await model.say("Hello", to: "bert")
    let refused = model.waiting.map { WristRefusal($0.saying, .noMac) }
    let bots = model.book?.bots ?? []
    func book(_ seconds: Double) -> WristBook {
      WristBook(
        bots: bots, isPaired: true, asOf: start.addingTimeInterval(seconds), refused: refused)
    }
    model.take(book(9))
    #expect(model.waiting.map(\.place) == [.back, .back] && shelf.words == model.waiting)
    #expect(model.waiting(for: "ada").first?.why == "Your Mac cannot be reached now.")

    // The same list comes with every book. It does not mean the new try.
    clock.seconds = 60
    let id = try #require(refused.first?.id)
    await model.again(id)
    model.take(book(70))
    #expect(model.waiting(for: "ada").map(\.place) == [.onWatch])
    #expect(phone.state.withLock { $0.left.last?.id } == id)
  }

  // MARK: The book

  @Test func anUnpairedIPhoneLeavesNothingOnTheWatch() async {
    let model = await opened()
    phone.state.withLock { $0.isNear = false }
    await model.say("Buy milk", to: "ada")
    model.take(.empty(at: start.addingTimeInterval(1)))
    #expect(model.book?.bots.isEmpty == true && model.waiting.isEmpty && shelf.words.isEmpty)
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
