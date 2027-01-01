import Foundation
import XinuPlatform
import XinuProtocol
import XinuSync
import XinuWrist

/// What this iPhone does for the owner's Watch (W51). The Watch has no way to the Mac and no key: it says something, and
/// this phone hands it on as a message that says so. Nothing is approved or signed here.
@MainActor
final class WatchDesk {
  private let client: Client
  private let hasWatch: @MainActor () -> Bool
  private let show: @MainActor (WristBook) throws -> Void
  private let now: @MainActor () -> Date
  private var following: Task<Void, Never>?
  /// The last book that the system took.
  private var shown: WristBook?
  /// Words that could neither be sent nor kept. They stand in each book until they are sent or the app ends. The Watch
  /// asks for each once more by itself, so nothing depends on them.
  private var refused: [WristRefusal] = []
  private static let mostRefused = 50

  init(
    client: Client, hasWatch: @escaping @MainActor () -> Bool,
    show: @escaping @MainActor (WristBook) throws -> Void,
    now: @escaping @MainActor () -> Date = { Date() }
  ) {
    self.client = client
    self.hasWatch = hasWatch
    self.show = show
    self.now = now
  }

  // MARK: What the Watch shows

  /// The app is open: writes the book now and at each change of the list, until `rest`.
  func follow() {
    following?.cancel()
    guard case .open(let workspace) = client.phase else { return }
    following = Task { [weak self] in
      for await _ in workspace.store.observeRoster() { await self?.write() }
    }
  }

  func rest() {
    following?.cancel()
    following = nil
    if !client.hasMac { forget() }
  }

  /// Also when the app was only woken for a moment. While the phone is locked the Watch keeps the last one.
  func write() async {
    guard client.hasMac else { return forget() }
    guard hasWatch(), let book = try? await book(), !Task.isCancelled, client.hasMac else { return }
    guard book.bots != shown?.bots || book.refused != shown?.refused || shown?.isPaired != true
    else { return }
    put(book)
  }

  /// The pairing is over, so nothing of it stays on the wrist.
  private func forget() {
    refused = []
    guard hasWatch(), shown?.isPaired != false else { return }
    put(.empty(at: now()))
  }

  private func put(_ book: WristBook) {
    // One that the system does not take now is written at the next change.
    if (try? show(book)) != nil { shown = book }
  }

  private func book() async throws -> WristBook {
    let bots = try await client.glances().map { bot, talk in
      WristBot(slug: bot.slug, name: bot.name, talk: talk.map(WristTalk.init))
    }
    return WristBook(bots: bots, isPaired: true, asOf: now(), refused: refused).fitted()
  }

  // MARK: What it asks

  func answer(_ ask: WristAsk) async -> WristAnswer {
    switch ask {
    case .book:
      guard client.hasMac else { return .book(.empty(at: now())) }
      return (try? await book()).map(WristAnswer.book) ?? .cannot(.phoneIsLocked)
    case .talk(let thread):
      guard client.hasMac else { return .cannot(.notPaired) }
      do { return .talk(WristTalk(try await client.glance(at: thread)).short) } catch {
        return .cannot(.noMac)
      }
    case .say(let saying): return await say(saying)
    }
  }

  /// Words that the Watch left for later.
  func take(_ saying: WristSaying) async {
    if case .cannot(let why) = await say(saying) {
      refused = (refused + [WristRefusal(saying, why)]).suffix(Self.mostRefused)
      await write()
    }
  }

  private func say(_ saying: WristSaying) async -> WristAnswer {
    // Only the last try counts.
    refused.removeAll { $0.id == saying.id }
    let said = await client.say(
      saying.words, to: saying.bot, in: saying.thread, as: saying.id, by: .watch)
    return switch said {
    case .sent(let thread): .took(thread: thread)
    case .kept: .keeps
    // Which talks there are is not known while the phone is locked.
    case .noTalk: .cannot(await canRead() ? .noTalk : .phoneIsLocked)
    case .notKept: .cannot(.noMac)
    case .notTaken: .cannot(.notTaken)
    case .tooLong: .cannot(.tooLong)
    case .unpaired: .cannot(.notPaired)
    }
  }

  private func canRead() async -> Bool { (try? await client.glances()) != nil }
}

extension WristTalk {
  init(_ glance: Glance) {
    self.init(
      thread: glance.thread,
      lines: glance.lines.map {
        WristLine(id: $0.id, isOwners: $0.isOwners, text: $0.text, op: $0.op)
      },
      doing: glance.needsOwner ? .needsPhone : glance.isAtWork ? .atWork : .nothing)
  }
}
