import Foundation
import Testing
import XinuPlatform
import XinuWrist

@testable import XinuDemo
@testable import XinuPhone
@testable import XinuSync

/// What this iPhone does for the owner's Watch (W51).
@MainActor @Suite struct WatchTests {
  private let start = Date(timeIntervalSince1970: 1_798_300_000)

  @MainActor private final class Wrist {
    var isThere = true
    var books: [WristBook] = []
  }
  private struct Closed: Error {}

  private func opened() async throws -> (Demo, Workspace) {
    let demo = try await Demo(pace: .milliseconds(1))
    await demo.client.start()
    await demo.client.unlock()
    guard case .open(let workspace) = demo.client.phase else { throw Closed() }
    for await roster in workspace.store.observeRoster() where roster.isRead { break }
    return (demo, workspace)
  }

  private func desk(_ demo: Demo, _ wrist: Wrist) -> WatchDesk {
    WatchDesk(
      client: demo.client, hasWatch: { wrist.isThere }, show: { wrist.books.append($0) },
      now: { [start] in start })
  }

  @Test func theWatchGetsTheBotsOnceAndOnlyWhenItIsThere() async throws {
    let (demo, workspace) = try await opened()
    let wrist = Wrist()
    wrist.isThere = false
    let desk = desk(demo, wrist)
    await desk.write()
    #expect(wrist.books.isEmpty)
    wrist.isThere = true
    await desk.write()
    await desk.write()
    let book = try #require(wrist.books.first)
    #expect(wrist.books.count == 1, "the same again is no news")
    #expect(book.isPaired)
    let there = try await workspace.glances().map { $0.bot.slug }
    #expect(book.bots.map(\.slug) == there)
    #expect(book.bots.contains { $0.talk?.lines.isEmpty == false })
  }

  @Test func whatIsSaidOnTheWristStandsInTheTalk() async throws {
    let (demo, workspace) = try await opened()
    // The list is read before the connection is live, and until then the phone only keeps what it is told.
    try #require(await workspace.isLive(within: .seconds(10), while: { true }))
    let desk = desk(demo, Wrist())
    let bot = try #require(try await workspace.glances().first { $0.talk != nil })
    let thread = try #require(bot.talk?.thread)
    let saying = WristSaying(
      bot: bot.bot.slug, thread: thread, words: "Feed the cat at six", at: start)
    #expect(await desk.answer(.say(saying)) == .took(thread: thread))
    #expect(await desk.answer(.say(saying)) == .took(thread: thread))
    let there = await demo.daemon.messages.filter { $0.clientOpId == saying.op }
    #expect(there.count == 1)
    guard case .talk(let talk) = await desk.answer(.talk(thread: thread)) else {
      Issue.record("no talk")
      return
    }
    #expect(talk.lines.contains { $0.op == saying.op && $0.isOwners })
  }

  /// Each book says which try came to nothing, until the same words have gone.
  @Test func whatCameToNothingIsSaidUntilItHasGone() async throws {
    let (demo, workspace) = try await opened()
    let wrist = Wrist()
    let desk = desk(demo, wrist)
    let bot = try #require(try await workspace.glances().first { $0.talk != nil })
    func saying(_ words: String, _ id: UUID = UUID()) -> WristSaying {
      WristSaying(id: id, bot: bot.bot.slug, thread: bot.talk?.thread, words: words, at: start)
    }
    let long = String(repeating: "a", count: Workspace.largestMessage)
    let (one, two) = (saying(long), saying(long))
    await desk.take(one)
    await desk.take(two)
    #expect(
      wrist.books.last?.refused == [WristRefusal(one, .tooLong), WristRefusal(two, .tooLong)])
    await desk.take(saying("Feed the cat", one.id))
    await desk.write()
    #expect(wrist.books.last?.refused == [WristRefusal(two, .tooLong)])
  }

  @Test func afterThePairingNothingStaysOnTheWrist() async throws {
    let (demo, _) = try await opened()
    let wrist = Wrist()
    let desk = desk(demo, wrist)
    await desk.write()
    await demo.client.wipe()
    desk.rest()
    #expect(wrist.books.last?.isPaired == false && wrist.books.last?.bots.isEmpty == true)
    #expect(await desk.answer(.book) == .book(.empty(at: start)))
    #expect(await desk.answer(.talk(thread: "thr_1")) == .cannot(.notPaired))
    let saying = WristSaying(bot: "sage", thread: "thr_1", words: "Hello", at: start)
    #expect(await desk.answer(.say(saying)) == .cannot(.notPaired))
    await desk.take(saying)
    #expect(wrist.books.last?.isPaired == false)
  }

  /// A new file can be written while the phone is locked, which a simulator cannot show. The rest of it can be seen here.
  @Test func theShelfGivesBackWhatItTookUntilItIsCleared() throws {
    let shelf = PhoneShelf(
      folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    defer { try? shelf.clear() }
    #expect(try shelf.read().isEmpty)
    try shelf.put(Data("one".utf8), as: "a")
    try shelf.put(Data("two".utf8), as: "a")
    try shelf.put(Data("three".utf8), as: "b")
    #expect(try shelf.read() == ["a": Data("two".utf8), "b": Data("three".utf8)])
    let folder = try shelf.folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
    #expect(folder.isExcludedFromBackup == true)
    try shelf.remove("a")
    try shelf.remove("a")
    #expect(try shelf.read().keys.sorted() == ["b"])
    try shelf.clear()
    #expect(try shelf.read().isEmpty)
  }

  /// Nobody needs a Watch: without its app in the build nothing of the system is asked.
  @Test func aBuildWithoutTheWatchHasNoLine() {
    let has = Bundle.main.object(forInfoDictionaryKey: "XinuHasWatch") as? Bool == true
    #expect((WatchLine.standard(on: PhoneSession()) != nil) == has)
  }
}
