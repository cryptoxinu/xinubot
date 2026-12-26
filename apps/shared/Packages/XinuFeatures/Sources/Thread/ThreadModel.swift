import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// One open thread: what is in it, what is being typed, and what was seen.
@MainActor @Observable
public final class ThreadModel {
  /// After this time a run offers a second thread, so that the owner need not wait (rule 11).
  static let longRun: TimeInterval = 60
  private static let page = 60

  public let id: ThreadId
  let workspace: Workspace
  private(set) var content = ThreadContent()
  private(set) var items: [TimelineItem] = []
  /// What the store has of this talk, so that nothing has to look through all messages while a bot writes.
  private(set) var stored: Set<MessageId> = []
  private(set) var isLoaded = false
  private(set) var isLoadingOlder = false
  private var hasOlder = true
  private var limit = ThreadModel.page {
    didSet { if limit != oldValue { limitChanged?.finish() } }
  }
  /// The limit that what is shown was read with. A further page waits until the last one is there.
  private var shownLimit = ThreadModel.page

  /// What is written here. It belongs to the talk, so another screen of the same talk has the same one.
  let composer: ComposerState
  /// Grows each time the field of this screen should be ready to write in.
  private(set) var calls = 0

  /// The card that the owner opened. It is here however much was said after it.
  @ObservationIgnored private let card: CardId?
  @ObservationIgnored private let catalog: Catalog
  /// What is decoded stays so from one page to the next.
  @ObservationIgnored private let cache = ThreadCache()
  @ObservationIgnored private var limitChanged: AsyncStream<Void>.Continuation?
  @ObservationIgnored private var seen: Set<CardId> = []

  public init(
    _ id: ThreadId, workspace: Workspace, card: CardId? = nil, catalog: Catalog? = nil
  ) {
    self.id = id
    self.card = card
    self.workspace = workspace
    self.catalog = catalog ?? Catalog([])
    composer = ComposerState.of(id, in: workspace)
  }

  // MARK: Following the store

  /// Runs while the thread is on screen.
  func follow() async {
    await withTaskGroup { group in
      group.addTask { await self.composer.follow() }
      group.addTask { await self.followContent() }
    }
  }

  private func followContent() async {
    while !Task.isCancelled {
      let limit = limit
      let (sameLimit, limitChanged) = AsyncStream<Void>.makeStream()
      self.limitChanged = limitChanged
      let isOver = await withTaskGroup { group in
        // The stream ends when the store closes. Then this view goes away.
        group.addTask {
          await self.follow(limit)
          return true
        }
        group.addTask {
          for await _ in sameLimit {}
          return false
        }
        let first = await group.next() ?? true
        group.cancelAll()
        return first
      }
      if isOver { return }
    }
  }

  private func follow(_ limit: Int) async {
    let contents = workspace.store.observeThread(
      id, limit: limit, card: card, notes: catalog.lineEvents, cache: cache)
    for await content in contents {
      take(content)
      shownLimit = limit
    }
  }

  private func take(_ new: ThreadContent) {
    let grewAbove = isLoaded && new.messages.first?.id != content.messages.first?.id
    content = new
    stored = Set(new.messages.map(\.id))
    let items = Timeline.spaced(Timeline.rows(new, lines: catalog.lines(new.notes)))
    // The store may tell the same twice, and the second time nothing grew.
    if items != self.items {
      // What is new at the end comes in with a short movement. The first rows and older ones are simply there.
      if isLoaded, !grewAbove {
        withAnimation(Motion.calm(Motion.move)) { self.items = items }
      } else {
        self.items = items
      }
    }
    isLoaded = true
  }

  /// Another page of what was said before: from this device, then from the daemon.
  func loadOlder() async {
    guard isLoaded, hasOlder, !isLoadingOlder, limit == shownLimit else { return }
    isLoadingOlder = true
    defer { isLoadingOlder = false }
    if !content.more {
      guard workspace.link.isLive else { return }
      // A failed try says nothing about what there is. The next pull asks again.
      do { try await fetchOlder() } catch { return }
    }
    limit += Self.page
  }

  /// A page of history can hold no message at all, as after a long run. Then the next one is asked for.
  private func fetchOlder() async throws {
    let shown = content.messages.count
    while hasOlder {
      let first = try await workspace.store.firstSeq(of: id)
      hasOlder = try await workspace.older(id, before: first)
      let stored = try await workspace.store.thread(id, limit: shown + 1)
      if stored.messages.count > shown { return }
      // More is said to come, and nothing did.
      let now = try await workspace.store.firstSeq(of: id)
      if (now ?? .max) >= (first ?? .max) { hasOlder = false }
    }
  }

  /// What a screen left for the field.
  func take(_ wish: Wish) {
    composer.take(wish)
    calls += 1
  }

  // MARK: The run

  /// Stop stands alone only while there is nothing to send.
  var offersSend: Bool { !canStop || composer.holdsSend }

  /// Known to run now, or to have run when the link was last there. Without one Stop waits in the outbox.
  var canStop: Bool { content.run?.isActive == true }
  var isRunning: Bool { canStop && workspace.link.isLive }
  var stopWaits: Bool { canStop && isStopping && !workspace.link.takesStop }

  func stop() async {
    guard let run = content.run, run.isActive else { return }
    do { try await workspace.cancel(run: run.id, in: id) } catch {
      composer.problem = Words.problem(error)
    }
  }

  /// A Stop that got nowhere can be tapped again.
  var isStopping: Bool {
    content.outbox.contains {
      $0.mutation.kind == .cancel && [.queued, .sending, .accepted].contains($0.state)
    }
  }

  /// The Mac left the run alone after a Stop, because the owner asked it something more since.
  var goesOn: Bool {
    canStop
      && content.outbox.last { $0.mutation.kind == .cancel }.map {
        $0.state == .refused
          && $0.lastError?.rawValue == CancelAnswer.Reason.newerMessage.rawValue
      } ?? false
  }

  /// The last thing the owner wrote had a key in it, and the Mac took it out before anybody read it.
  var hidKey: Bool {
    guard let last = content.messages.last(where: { $0.role == .owner }) else { return false }
    // What the daemon puts in the place of a key or a password (`redact/patterns.ts`).
    let takenOut = /\[removed: (?:api_key|password|token|private_key)\]/
    return last.blocks.contains {
      if case .text(let text) = $0 { text.text.contains(takenOut) } else { false }
    }
  }

  func offersNewThread(at now: Date) -> Bool {
    guard isRunning, let run = content.run else { return false }
    return now.timeIntervalSince1970 * 1000 - Double(run.startedAt) > Self.longRun * 1000
  }

  @ObservationIgnored private var isAsking = false

  /// A second thread with the same bot. What stood in the field at the tap goes there. The Mac may take a while to make
  /// the thread, and what the owner writes or changes meanwhile was not meant by the tap: it stays here, unsent.
  func askInNewThread() async -> ThreadId? {
    guard !isAsking, let thread = content.thread else { return nil }
    isAsking = true
    defer { isAsking = false }
    let meant = composer.canSend ? composer.typed : nil
    do {
      let new = try await workspace.newThread(bot: thread.bot, space: thread.space)
      if let meant, composer.canSend, composer.typed == meant {
        // Where it could not be sent it is in the field again, and so is the reason.
        guard await composer.send(to: new.id) else { return nil }
      }
      return new.id
    } catch {
      composer.problem = Words.problem(error)
      return nil
    }
  }

  // MARK: Seen and read

  /// The end of the thread was in front of the owner for a second.
  func readToTheEnd() async {
    // Whoever is back at the end needs no longer all that was read further up.
    if limit > Self.page * 4 {
      limit = Self.page
      hasOlder = true
    }
    guard let seq = content.lastSeq else {
      // It came with a snapshot, which gives no numbers. When there is one, the screen asks this again.
      if !content.messages.isEmpty { try? await findNumber() }
      return
    }
    await workspace.ownerState.read(id, upTo: seq)
  }

  /// The last events of a talk can hold no message at all, so it goes back until there is one.
  private func findNumber() async throws {
    while try await workspace.store.thread(id, limit: 1).lastSeq == nil {
      let first = try await workspace.store.firstSeq(of: id)
      let more = try await workspace.older(id, before: first)
      guard more, try await workspace.store.firstSeq(of: id) != first else { return }
    }
  }

  func saw(_ card: CardRecord) async {
    guard card.state == .open, workspace.link.isLive, seen.insert(card.id).inserted else { return }
    // One that did not arrive is told again when the card is looked at again.
    if await !workspace.seen(card) { seen.remove(card.id) }
  }

  func status(of card: CardRecord, now: Date) -> CardStatus {
    Timeline.status(
      of: card, content, link: workspace.link, canApprove: workspace.canApprove, now: now)
  }
}
