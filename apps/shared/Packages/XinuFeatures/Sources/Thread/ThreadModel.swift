import Foundation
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
  private(set) var rows: [TimelineRow] = []
  private(set) var isLoaded = false
  private(set) var isLoadingOlder = false
  private var hasOlder = true
  private var limit = ThreadModel.page {
    didSet { if limit != oldValue { limitChanged?.finish() } }
  }

  // The composer.
  var text = "" {
    didSet { if text != oldValue, !isTakingOver { changed() } }
  }
  private(set) var ranges: [TextSpan] = []
  private(set) var attachments: [AttachmentBlock] = []
  private(set) var other: UnsentText?
  var problem: String?
  /// Files that are being read and copied. The message waits for them.
  private var attaching = 0

  @ObservationIgnored private let catalog: Catalog
  /// What is decoded stays so from one page to the next.
  @ObservationIgnored private let cache = ThreadCache()
  @ObservationIgnored private var limitChanged: AsyncStream<Void>.Continuation?
  @ObservationIgnored private var isTakingOver = false
  @ObservationIgnored private var seen: Set<CardId> = []

  public init(_ id: ThreadId, workspace: Workspace, catalog: Catalog? = nil) {
    self.id = id
    self.workspace = workspace
    self.catalog = catalog ?? Catalog([])
  }

  // MARK: Following the store

  /// Runs while the thread is on screen.
  func follow() async {
    await withTaskGroup { group in
      group.addTask { await self.followComposer() }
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
      id, limit: limit, notes: catalog.lineEvents, cache: cache)
    for await content in contents { take(content) }
  }

  private func take(_ new: ThreadContent) {
    content = new
    let rows = Timeline.rows(new, lines: catalog.lines(new.notes))
    // The first rows are there at once; later ones come in with a short movement.
    if isLoaded { withAnimation(Motion.settle) { self.rows = rows } } else { self.rows = rows }
    isLoaded = true
  }

  private func followComposer() async {
    await hydrate()
    for await _ in workspace.store.observeComposer(id) {
      // A change that was announced may be older than the last key. What the store holds now decides.
      guard let composer = try? await workspace.store.composer(id) else { return }
      other = composer.other
      let typed = UnsentText(text: text, ranges: ranges, attachments: attachments)
      // What is typed here is newer than its own echo. Only another device's text or a sent one comes in.
      guard !composer.dirty, composer.text != typed, !isBehind else { continue }
      show(composer.text)
    }
  }

  /// What was typed here before comes back into the field first. Whoever was faster than that has both texts.
  private func hydrate() async {
    guard !isHydrated, let stored = try? await workspace.store.composer(id), !isHydrated else {
      return
    }
    isHydrated = true
    other = stored.other
    if text.isEmpty, attachments.isEmpty { return show(stored.text) }
    let lead = stored.text.text.isEmpty ? "" : stored.text.text + "\n"
    let offset = lead.utf16.count
    show(
      UnsentText(
        text: lead + text,
        ranges: stored.text.ranges
          + ranges.map {
            TextSpan(start: $0.start + offset, end: $0.end + offset, kind: $0.kind)
          },
        attachments: stored.text.attachments + attachments))
    changed()
  }
  /// Until then nothing is saved, for it would take the place of what is stored.
  @ObservationIgnored private var isHydrated = false

  /// A keystroke is on its way to the store.
  @ObservationIgnored private var saving = 0
  private var isBehind: Bool { saving > 0 }

  private func show(_ unsent: UnsentText) {
    isTakingOver = true
    text = unsent.text
    isTakingOver = false
    ranges = unsent.ranges
    attachments = unsent.attachments
  }

  /// Another page of what was said before: from this device, then from the daemon.
  func loadOlder() async {
    guard isLoaded, hasOlder, !isLoadingOlder else { return }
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
    }
  }

  // MARK: Typing

  func edited(_ change: TextChange) { ranges = Composition.apply(change, to: ranges) }

  private func changed() {
    problem = nil
    guard isHydrated else { return }
    let unsent = UnsentText(text: text, ranges: ranges, attachments: attachments)
    saving += 1
    Task {
      await workspace.ownerState.type(unsent, in: id)
      saving -= 1
    }
  }

  func quote(_ words: String) {
    let lead = text.isEmpty ? "" : "\n"
    let start = text.utf16.count + lead.utf16.count
    let quoted = "“\(words)”"
    ranges.append(TextSpan(start: start, end: start + quoted.utf16.count, kind: .quoted))
    text += lead + quoted + "\n"
  }

  func attach(_ data: Data, name: String, mediaType: String) async {
    await attach { [workspace] in
      try await workspace.attach(data, name: name, mediaType: mediaType)
    }
  }

  func attach(contentsOf url: URL, mediaType: String) async {
    await attach { [workspace] in
      do {
        return try await workspace.attach(
          contentsOf: url, name: url.lastPathComponent, mediaType: mediaType)
      } catch is CocoaError { throw UnreadableFile() }
    }
  }

  private struct UnreadableFile: Error {}

  private func attach(_ file: () async throws -> AttachmentBlock) async {
    attaching += 1
    defer { attaching -= 1 }
    do {
      attachments.append(try await file())
      changed()
    } catch is UnreadableFile { problem = "This file cannot be read." } catch {
      problem = Words.problem(error)
    }
  }

  func remove(_ attachment: AttachmentBlock) {
    attachments.removeAll { $0 == attachment }
    changed()
  }

  func settle(useOther: Bool) {
    let taken = other
    other = nil
    if useOther, let taken { show(taken) }
    Task { await workspace.ownerState.settle(id, useOther: useOther) }
  }

  var canSend: Bool { attaching == 0 && hasWords }

  private var hasWords: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
  }

  /// The blocks of what is typed, or nil when there is nothing.
  private func blocks() -> [MessageBlock]? {
    guard canSend else { return nil }
    let (words, spans) = Composition.trimmed(text, ranges)
    var blocks: [MessageBlock] = attachments.map(MessageBlock.attachment)
    if !words.isEmpty {
      blocks.append(
        .text(TextBlock(text: words, inputKind: .typed, ranges: spans.isEmpty ? nil : spans)))
    }
    return blocks
  }

  func send(to thread: ThreadId? = nil) async {
    let seen = text
    await hydrate()
    // Words from before came into the field just now. The owner has not seen them with these.
    guard text == seen, let blocks = blocks() else { return }
    // The emptying of the field is on its way to the store with the message.
    saving += 1
    defer { saving -= 1 }
    let kept = UnsentText(text: text, ranges: ranges, attachments: attachments)
    show(UnsentText(text: "", ranges: [], attachments: []))
    do {
      try await workspace.send(blocks, in: thread ?? id)
      if thread != nil {
        await workspace.ownerState.type(UnsentText(text: "", ranges: [], attachments: []), in: id)
      }
    } catch {
      show(kept)
      changed()
      problem = Words.problem(error)
    }
  }

  // MARK: The run

  /// Known to run now, or known to have run last while only Stop goes out.
  var canStop: Bool {
    content.run?.isActive == true && workspace.link.takesStop && attaching == 0
  }
  var isRunning: Bool { canStop && workspace.link.isLive }

  func stop() async {
    guard let run = content.run, run.isActive else { return }
    do { try await workspace.cancel(run: run.id, in: id) } catch {
      problem = Words.problem(error)
    }
  }

  /// A Stop that got nowhere can be tapped again.
  var isStopping: Bool {
    content.outbox.contains {
      $0.mutation.kind == .cancel && [.queued, .sending, .accepted].contains($0.state)
    }
  }

  func offersNewThread(at now: Date) -> Bool {
    guard isRunning, let run = content.run else { return false }
    return now.timeIntervalSince1970 * 1000 - Double(run.startedAt) > Self.longRun * 1000
  }

  /// A second thread with the same bot. What is typed goes there.
  func askInNewThread() async -> ThreadId? {
    guard let thread = content.thread else { return nil }
    do {
      let new = try await workspace.newThread(bot: thread.bot, space: thread.space)
      if canSend { await send(to: new.id) }
      return new.id
    } catch {
      problem = Words.problem(error)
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
    guard let seq = content.lastSeq else { return }
    await workspace.ownerState.read(id, upTo: seq)
  }

  func saw(_ card: CardRecord) async {
    guard card.state == .open, workspace.link.isLive, seen.insert(card.id).inserted else { return }
    await workspace.seen(card)
  }

  func status(of card: CardRecord, now: Date) -> CardStatus {
    Timeline.status(
      of: card, content, link: workspace.link, canApprove: workspace.canApprove, now: now)
  }
}
