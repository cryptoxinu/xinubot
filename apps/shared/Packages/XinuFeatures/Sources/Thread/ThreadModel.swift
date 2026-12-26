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
  /// The last word of the Mac in this talk about its model. What was typed can change the model as well as a tap can.
  private(set) var modelNews: CardId?
  private(set) var isLoaded = false
  private(set) var isLoadingOlder = false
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
  /// The task that is being changed. Its name goes in front of what is sent.
  private(set) var about: String?
  /// Grows each time the field should be ready to write in.
  private(set) var calls = 0
  /// Files that are being read and copied. The message waits for them.
  private var attaching = 0

  /// The card that the owner opened. It is here however much was said after it.
  @ObservationIgnored private let card: CardId?
  @ObservationIgnored private let catalog: Catalog
  /// What is decoded stays so from one page to the next.
  @ObservationIgnored private let cache = ThreadCache()
  @ObservationIgnored private var limitChanged: AsyncStream<Void>.Continuation?
  @ObservationIgnored private var isTakingOver = false
  @ObservationIgnored private var seen: Set<CardId> = []

  public init(
    _ id: ThreadId, workspace: Workspace, card: CardId? = nil, catalog: Catalog? = nil,
    reach: Int = 0
  ) {
    self.id = id
    self.card = card
    self.workspace = workspace
    self.catalog = catalog ?? Catalog([])
    readComposer = { try await workspace.store.composer(id) }
    // Whoever comes back to an older row has it at once, with a page more for what was said since.
    if reach > 0 { (limit, shownLimit) = (reach + Self.page, reach + Self.page) }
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
      id, limit: limit, card: card, notes: catalog.lineEvents, cache: cache)
    for await content in contents {
      take(content)
      shownLimit = limit
    }
  }

  private func take(_ new: ThreadContent) {
    let grewAbove = isLoaded && new.all.first?.id != content.all.first?.id
    content = new
    stored = Set(new.all.map(\.id))
    let news = Self.modelNews(in: new.cards)
    // Whoever looks at it looks again only when there is another one.
    if news != modelNews { modelNews = news }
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

  static func modelNews(in cards: [CardRecord]) -> CardId? {
    cards.last { card in
      if case .notice(let notice) = card.body { notice.isAboutModels } else { false }
    }?.id
  }

  private func followComposer() async {
    await hydrate()
    for await _ in workspace.store.observeComposer(id) {
      guard await takeStored() else { return }
    }
  }

  /// A change that was announced may be older than the last key. What the store holds now decides. Returns false when
  /// the store is closed.
  @discardableResult
  private func takeStored() async -> Bool {
    var composer: ComposerText
    var known: Int
    repeat {
      known = saves
      guard let answer = try? await readComposer() else { return false }
      composer = answer
      // A key that came and was saved while this was read is newer than the answer, which would take it away again.
    } while known != saves && !isBehind
    other = composer.other
    // While keys are on their way to the store it is behind the field. The last of them looks again.
    guard !isBehind else {
      hasNews = true
      return true
    }
    let typed = UnsentText(text: text, ranges: ranges, attachments: attachments)
    // What is typed here is newer than its own echo. Only another device's text or a sent one comes in.
    if !composer.dirty, composer.text != typed { show(composer.text) }
    return true
  }

  /// What was typed here before comes back into the field first. Whoever was faster than that has both texts.
  private func hydrate() async {
    guard !isHydrated, let stored = try? await workspace.store.composer(id), !isHydrated else {
      return
    }
    isHydrated = true
    other = stored.other
    if text.isEmpty, attachments.isEmpty { return show(stored.text) }
    showFirst(stored.text)
  }

  /// Puts earlier words before what is in the field.
  private func showFirst(_ earlier: UnsentText) {
    show(
      earlier.followed(by: UnsentText(text: text, ranges: ranges, attachments: attachments)))
    changed()
  }
  /// Until then nothing is saved, for it would take the place of what is stored.
  @ObservationIgnored private var isHydrated = false

  /// Keystrokes and sent messages on their way to the store.
  @ObservationIgnored private var saving = 0
  @ObservationIgnored private var saves = 0
  /// A test holds the answer back.
  @ObservationIgnored var readComposer: () async throws -> ComposerText
  @ObservationIgnored private var lastSave: Task<Void, any Error>?
  private var isBehind: Bool { saving > 0 }
  /// The store told of a change while it was behind.
  @ObservationIgnored private var hasNews = false

  /// One after the other, so the store sees a tap on Send between the keys before and after it.
  @discardableResult
  private func save(
    _ work: @escaping @MainActor (Workspace) async throws -> Void
  ) -> Task<Void, any Error> {
    saving += 1
    saves += 1
    let task = Task { [workspace, lastSave] in
      defer {
        saving -= 1
        if hasNews, !isBehind {
          hasNews = false
          Task { await takeStored() }
        }
      }
      _ = await lastSave?.result
      try await work(workspace)
    }
    lastSave = task
    return task
  }

  private func show(_ unsent: UnsentText) {
    isTakingOver = true
    text = unsent.text
    isTakingOver = false
    ranges = unsent.ranges
    attachments = unsent.attachments
  }

  /// Another page of what was said before: from this device, then from the daemon.
  func loadOlder() async {
    guard isLoaded, content.more || content.older != nil, limit == shownLimit else { return }
    guard !isLoadingOlder else { return }
    isLoadingOlder = true
    defer { isLoadingOlder = false }
    if !content.more {
      // A failed try says nothing about what there is. The next pull asks again.
      guard await fetchOlder() else { return }
    }
    limit += Self.page
  }

  private func fetchOlder() async -> Bool {
    guard workspace.link.isLive else { return false }
    do {
      try await readOlder()
      lastPullFailed = false
      return true
    } catch {
      lastPullFailed = !Task.isCancelled
      return false
    }
  }

  /// A page of history can hold no message at all, as after a long run. Then the next one is asked for, and where a
  /// thread began, that of the one that it goes on from.
  private func readOlder() async throws {
    let shown = content.all.count
    var older = content.older
    while let thread = older {
      let first = try await workspace.store.firstSeq(of: thread)
      _ = try await workspace.older(thread, before: first)
      let stored = try await workspace.store.thread(id, limit: shown + 1)
      if stored.all.count > shown { return }
      // More is said to come, and nothing did.
      let now = try await workspace.store.firstSeq(of: thread)
      if stored.older == thread, (now ?? .max) >= (first ?? .max) { return }
      older = stored.older
    }
  }

  // MARK: Going on from another thread

  /// What a thread that goes on from another one can show of that one.
  enum Earlier: Equatable { case shown, coming, offline, failed, gone }
  private var lastPullFailed = false

  /// Nil for a thread that began by itself, and while its beginning is further up.
  var earlier: Earlier? {
    guard Timeline.goesOn(content) else { return nil }
    if !content.earlier.isEmpty { return .shown }
    guard content.older != nil else { return .gone }
    guard workspace.link.isLive else { return .offline }
    return lastPullFailed ? .failed : .coming
  }

  /// Whether it is worth asking the Mac for what was said before.
  var lacksEarlier: Bool { earlier == .coming || earlier == .failed }

  /// Nobody has to pull for it: without it the thread seems to begin with nothing.
  func bringEarlier() async {
    guard lacksEarlier, !isLoadingOlder else { return }
    isLoadingOlder = true
    lastPullFailed = false
    defer { isLoadingOlder = false }
    _ = await fetchOlder()
  }

  /// Whether it was said in a thread that this one goes on from.
  func isEarlier(_ message: MessageRecord) -> Bool { message.threadId != id }

  /// A new thread that begins with what was said up to this message. Nil when there is none.
  func goOn(from message: MessageId) async -> ThreadId? {
    guard !isAsking, let thread = content.thread else { return nil }
    isAsking = true
    defer { isAsking = false }
    do {
      return try await workspace.newThread(bot: thread.bot, space: thread.space, from: message).id
    } catch DaemonError.refused(let body) where body.code == .conflict {
      problem = "Your bot has not read this message yet. Try again in a moment."
    } catch { problem = Words.problem(error) }
    return nil
  }

  // MARK: Typing

  func edited(_ change: TextChange) { ranges = Composition.apply(change, to: ranges) }

  private func changed() {
    problem = nil
    guard isHydrated else { return }
    let unsent = UnsentText(text: text, ranges: ranges, attachments: attachments)
    save { [id] in await $0.ownerState.type(unsent, in: id) }
  }

  func quote(_ words: String) {
    let lead = text.isEmpty ? "" : "\n"
    let start = text.utf16.count + lead.utf16.count
    let quoted = "“\(words)”"
    ranges.append(TextSpan(start: start, end: start + quoted.utf16.count, kind: .quoted))
    text += lead + quoted + "\n"
  }

  /// What a screen left for the field. What is written there already stays.
  func take(_ wish: Wish) {
    about = wish.about
    if !wish.words.isEmpty, !text.hasPrefix(wish.words) {
      ranges = Composition.moved(ranges, by: wish.words)
      text = wish.words + text
    }
    calls += 1
  }
  func dropAbout() { about = nil }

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
  /// Stop stands alone only while there is nothing to send.
  var offersSend: Bool { !canStop || hasWords || attaching > 0 }

  private var hasWords: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
  }

  /// The blocks of what is typed, or nil when there is nothing.
  private func blocks() -> [MessageBlock]? {
    guard canSend else { return nil }
    let (typed, typedSpans) = Composition.trimmed(text, ranges)
    let (words, spans) = Composition.addressed(typed, typedSpans, to: about)
    var blocks: [MessageBlock] = attachments.map(MessageBlock.attachment)
    if !words.isEmpty {
      blocks.append(
        .text(TextBlock(text: words, inputKind: .typed, ranges: spans.isEmpty ? nil : spans)))
    }
    return blocks
  }

  /// What was typed under the lock, behind the words of the field. Neither the store nor the outbox ever has it.
  func say(secret: String) async throws {
    let before = text
    try await workspace.secrets.say(
      before: before.isEmpty ? "" : before + " ", secret: secret, after: "", in: id)
    guard text == before else { return }
    ranges = []
    text = ""
  }

  /// Whether it is kept to be sent.
  @discardableResult
  func send(to thread: ThreadId? = nil) async -> Bool {
    let seen = text
    await hydrate()
    // Words from before came into the field just now. The owner has not seen them with these.
    guard text == seen, let blocks = blocks() else { return false }
    let kept = UnsentText(text: text, ranges: ranges, attachments: attachments)
    let task = about
    about = nil
    show(UnsentText(text: "", ranges: [], attachments: []))
    do {
      try await save { [id] in
        try await $0.send(blocks, in: thread ?? id, typed: kept, from: id)
      }.value
      return true
    } catch {
      showFirst(kept)
      about = task
      problem = Words.problem(error)
      return false
    }
  }

  // MARK: The run

  /// Known to run now, or to have run when the link was last there. Without one Stop waits in the outbox.
  var canStop: Bool { content.run?.isActive == true }
  var isRunning: Bool { canStop && workspace.link.isLive }
  /// It works by itself, and does not wait for the owner.
  var isAnswering: Bool { isRunning && content.run?.state != .needsOwner }
  var stopWaits: Bool { canStop && isStopping && !workspace.link.takesStop }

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
    var typed: UnsentText { UnsentText(text: text, ranges: ranges, attachments: attachments) }
    let meant = canSend ? typed : nil
    do {
      let new = try await workspace.newThread(bot: thread.bot, space: thread.space)
      if let meant, canSend, typed == meant {
        // Where it could not be sent it is in the field again, and so is the reason.
        guard await send(to: new.id) else { return nil }
      }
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
    var status = Timeline.status(
      of: card, content, link: workspace.link, canApprove: workspace.canApprove, now: now)
    status.noOK = workspace.whyNoOK(card)
    return status
  }
}
