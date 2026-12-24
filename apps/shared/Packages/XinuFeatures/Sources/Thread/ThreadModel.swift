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

  // The composer.
  var text = "" {
    didSet { if text != oldValue, !isTakingOver { changed() } }
  }
  private(set) var ranges: [TextSpan] = []
  private(set) var attachments: [AttachmentBlock] = []
  private(set) var other: UnsentText?
  var problem: String?

  @ObservationIgnored private var isTakingOver = false
  @ObservationIgnored private var limitChanged: AsyncStream<Void>.Continuation?
  @ObservationIgnored private var seen: Set<CardId> = []

  public init(_ id: ThreadId, workspace: Workspace) {
    self.id = id
    self.workspace = workspace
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
    for await content in workspace.store.observeThread(id, limit: limit) {
      take(content)
      shownLimit = limit
    }
  }

  private func take(_ new: ThreadContent) {
    let grewAbove = isLoaded && new.messages.first?.id != content.messages.first?.id
    content = new
    stored = Set(new.messages.map(\.id))
    let items = Timeline.spaced(Timeline.rows(new))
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

  private func followComposer() async {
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
    guard isLoaded, hasOlder, !isLoadingOlder, limit == shownLimit else { return }
    isLoadingOlder = true
    defer { isLoadingOlder = false }
    if !content.more {
      guard workspace.link.isLive else { return }
      let first = try? await workspace.store.firstSeq(of: id)
      hasOlder = (try? await workspace.older(id, before: first)) ?? false
    }
    limit += Self.page
  }

  // MARK: Typing

  func edited(_ change: TextChange) { ranges = Composition.apply(change, to: ranges) }

  private func changed() {
    problem = nil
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

  func attach(_ data: Data, name: String, mediaType: String) {
    do {
      attachments.append(try workspace.attach(data, name: name, mediaType: mediaType))
      changed()
    } catch { problem = Words.problem(error) }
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

  var canSend: Bool {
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
    guard let blocks = blocks() else { return }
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
  var canStop: Bool { content.run?.isActive == true && workspace.link.takesStop }
  var isRunning: Bool { canStop && workspace.link.isLive }

  func stop() async {
    guard let run = content.run, run.isActive else { return }
    do { try await workspace.cancel(run: run.id, in: id) } catch {
      problem = Words.problem(error)
    }
  }

  var isStopping: Bool { content.outbox.contains { $0.mutation.kind == .cancel } }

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
