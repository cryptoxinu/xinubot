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
  /// Grows each time the talk begins with something else: older messages came in, or what stood there is gone.
  private(set) var page = 0
  /// Hears of a page before the list has it.
  @ObservationIgnored var pageComes: ((Int) -> Void)?
  /// What the store has of this talk, so that nothing has to look through all messages while a bot writes.
  private(set) var stored: Set<MessageId> = []
  /// The last word of the Mac in this talk about its model. What was typed can change the model as well as a tap can.
  private(set) var modelNews: CardId?
  /// The picker and all the answers in this talk share today's spending state.
  var models: ModelPickerAnswer?
  var changingStrong = false
  private(set) var latestOffer: MessageId?
  /// Start scrolling only once the page with the requested row has arrived.
  var sought: TalkFind.Hit? {
    guard let destination, stored.contains(destination.message) else { return nil }
    return destination.hit
  }
  private var destination: (message: MessageId, hit: TalkFind.Hit)?
  @ObservationIgnored private var soughtBefore = 0
  private(set) var isLoaded = false
  var hasSecondOpinion = false
  private(set) var askingOpinion = false
  private(set) var isLoadingOlder = false
  private var limit = ThreadModel.page {
    didSet { if limit != oldValue { limitChanged?.finish() } }
  }
  /// The limit that what is shown was read with. A further page waits until the last one is there.
  private var shownLimit = ThreadModel.page

  /// What is written here. It belongs to the talk, so another screen of the same talk has the same one.
  let composer: ComposerState
  /// Each window presents and dismisses its own PIN, even when the draft is shared.
  let pin = PinPresenter()
  /// Only the screen that asked presents the warning. The answer is shared across talks on this device.
  var photoWarning: PhotoWarning?
  @ObservationIgnored var photoDefaults = UserDefaults.standard
  /// Grows each time the field of this screen should be ready to write in.
  private(set) var calls = 0

  /// The card that the owner opened. It is here however much was said after it.
  @ObservationIgnored private let card: CardId?
  @ObservationIgnored private let catalog: Catalog
  /// What is decoded stays so from one page to the next.
  @ObservationIgnored private let cache = ThreadCache()
  /// Where the page begins. It outlives a page that lies over the talk for a while.
  @ObservationIgnored private var start = PageStart()
  @ObservationIgnored private var limitChanged: AsyncStream<Void>.Continuation?
  @ObservationIgnored private var seen: Set<CardId> = []

  public init(
    _ id: ThreadId, workspace: Workspace, card: CardId? = nil, catalog: Catalog? = nil,
    reach: Int = 0
  ) {
    self.id = id
    self.card = card
    self.workspace = workspace
    self.catalog = catalog ?? Catalog([])
    composer = ComposerState.of(id, in: workspace)
    // Whoever comes back to an older row has it at once, with a page more for what was said since.
    if reach > 0 { (limit, shownLimit) = (reach + Self.page, reach + Self.page) }
  }

  // MARK: Following the store

  /// Runs while the thread is on screen.
  func follow() async {
    // Restore the destination before the first view of the job decides whether it still applies.
    await composer.load()
    await withTaskGroup { group in
      group.addTask { await self.composer.follow() }
      group.addTask { await self.followContent() }
    }
  }

  /// A newly requested card can start watching immediately, without waiting for the composer.
  func followContent() async {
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
      id, limit: limit, card: card, notes: catalog.lineEvents, cache: cache, from: start)
    for await content in contents {
      take(content)
      shownLimit = limit
    }
  }

  private func take(_ new: ThreadContent) {
    let isOtherMessage = new.all.first?.id != content.all.first?.id
    content = new
    stored = Set(new.all.map(\.id))
    let news = Self.modelNews(in: new.cards)
    // Whoever looks at it looks again only when there is another one.
    if news != modelNews { modelNews = news }
    let items = Timeline.spaced(Timeline.rows(new, lines: catalog.lines(new.notes)))
    // The store may tell the same twice, and the second time nothing grew.
    if items != self.items {
      // Cards alone can come in above the first message too.
      let isOtherStart =
        isLoaded && !self.items.isEmpty
        && (isOtherMessage || Self.first(of: items) != Self.first(of: self.items))
      if isOtherStart {
        pageComes?(page + 1)
        page += 1
      }
      // The talk may have crossed the threshold since the picker was read.
      let offer = items.reversed().lazy.compactMap { item -> MessageId? in
        guard case .answered(let id, let by) = item.row, by.offer == .strongToday else {
          return nil
        }
        return id
      }.first
      if latestOffer != offer { latestOffer = offer }
      // What is new at the end comes in with a short movement. The first rows and older ones are simply there. After a
      // lock the first rows can come late, and an animation would show the talk as known before its rows are in it.
      if isLoaded, !isOtherStart, !self.items.isEmpty {
        withAnimation(Motion.calm(Motion.move)) { self.items = items }
      } else {
        self.items = items
      }
    }
    // There is nothing left beside which something could be asked.
    if new.isKnown, composer.isBeside, !canStop { composer.isBeside = false }
    isLoaded = true
  }

  /// The line of a day above it comes and goes.
  private static func first(of items: [TimelineItem]) -> String? {
    items.first { !$0.row.isMoment }?.id
  }

  static func modelNews(in cards: [CardRecord]) -> CardId? {
    cards.last { card in
      if case .notice(let notice) = card.body { notice.isAboutModels } else { false }
    }?.id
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
    limit = reached + Self.page
  }

  /// How many messages may be shown now: those that were asked for, and what was said since.
  private var reached: Int { max(limit, content.all.count) }

  /// Shows at least so many of the last messages, all of which this device has.
  func reach(back count: Int) { if count > reached { limit = count + Self.page } }

  /// Goes to the message that ordered an act.
  func seek(_ order: OwnersOrder) {
    guard let message = order.message, message.threadId == id else { return }
    endSeeking()
    let step = soughtBefore
    func go(_ back: Int) {
      guard step == soughtBefore, back > 0 else { return }
      reach(back: back)
      let hit = TalkFind.Hit(row: TimelineRow.message(message).id, back: back, step: step)
      destination = (message.id, hit)
    }
    if let back = order.back {
      go(back)
    } else {
      Task {
        do {
          go(try await workspace.store.messagesBack(to: message.id, in: id))
        } catch {
          if step == soughtBefore { composer.problem = Words.problem(error) }
        }
      }
    }
  }

  func endSeeking() {
    soughtBefore += 1
    destination = nil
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
  var lacksEarlier: Bool { earlier == .coming || earlier == .failed || lacksCards }

  /// A snapshot brings the messages and the cards that are open. In a talk without a message nothing else asks for its
  /// events, and it would look empty although a card in it ran out.
  private var lacksCards: Bool {
    isLoaded && content.thread != nil && content.all.isEmpty && content.older != nil
      && workspace.link.isLive
  }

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

  func askForOpinion(_ message: MessageId, stage: Stage) async {
    guard !askingOpinion, hasSecondOpinion,
      let answer = content.messages.first(where: { $0.id == message }),
      MessageOffer.on(answer, isEarlier: isEarlier(answer)).contains(.secondOpinion),
      SecondOpinion.available(in: content, for: answer, on: workspace.deviceId)
    else { return }
    askingOpinion = true
    defer { askingOpinion = false }
    do {
      let asked = try await SecondOpinion.ask(answer, on: stage.host)
      stage.openOpinion(asked.cardId, in: id)
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
  }

  /// A new thread that begins with what was said up to this message. Nil when there is none.
  func goOn(from message: MessageId) async -> ThreadId? {
    guard !isAsking, let thread = content.thread else { return nil }
    isAsking = true
    defer { isAsking = false }
    do {
      return try await workspace.newThread(bot: thread.bot, space: thread.space, from: message).id
    } catch DaemonError.refused(let body) where body.code == .conflict {
      composer.problem = "Your bot has not read this message yet. Try again in a moment."
    } catch { composer.problem = Words.problem(error) }
    return nil
  }

  /// What a screen left for the field.
  func take(_ wish: Wish) {
    composer.take(wish)
    calls += 1
  }

  // MARK: The run

  /// Stop stands alone only while there is nothing to send.
  var offersSend: Bool { !offersStop || composer.holdsSend }

  /// What works here went on after its first part. Stopping it is the end of a job and not of an answer.
  var endsJob: Bool {
    content.legs.contains {
      if case .runLeg(let leg) = $0.payload { leg.runId == content.run?.id } else { false }
    }
  }
  /// A job that waits for the owner is ended on its card, and nothing else on the screen offers the same. Without the
  /// card there is still a way.
  var offersStop: Bool {
    canStop
      && !content.cards.contains { card in
        guard card.state == .open, card.runId == content.run?.id,
          case .notice(let notice) = card.body
        else { return false }
        return notice.code == NoticeModule.longWork && notice.actions.contains(.stopHere)
      }
  }

  /// Known to run now, or to have run when the link was last there. Without one Stop waits in the outbox.
  var canStop: Bool { content.run?.isActive == true }
  var isRunning: Bool { canStop && workspace.link.isLive }
  /// It works by itself, and does not wait for the owner.
  var isAnswering: Bool { isRunning && content.run?.state != .needsOwner }
  var stopWaits: Bool { canStop && isStopping && !workspace.link.takesStop }

  func stop() async {
    guard let run = content.run, run.isActive else { return }
    do { try await workspace.cancel(run: run.id, in: id) } catch {
      composer.problem = Words.problem(error)
    }
  }

  /// A Stop that got nowhere can be tapped again.
  var isStopping: Bool { content.run.map { isStopping($0.id) } ?? false }

  /// Of the work of the talk, or of one that answers beside it. Each is stopped alone.
  func isStopping(_ run: RunId) -> Bool {
    stops(of: run).contains { [.queued, .sending, .accepted].contains($0.state) }
  }
  private func stops(of run: RunId) -> [OutboxItem] {
    content.outbox.filter {
      $0.mutation.kind == .cancel && $0.mutation.route == Workspace.cancelRoute(run)
    }
  }

  func stop(_ aside: AsideRun) async {
    guard !isStopping(aside.id) else { return }
    do { try await workspace.cancel(run: aside.id, in: id) } catch {
      composer.problem = Words.problem(error)
    }
  }

  /// The Mac left the run alone after a Stop, because the owner asked it something more since.
  var goesOn: Bool {
    canStop
      && content.run.flatMap { stops(of: $0.id).last }.map {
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

  /// Nil while nothing runs, so that no clock has to.
  var offersNewThreadFrom: Date? {
    guard isRunning, let run = content.run else { return nil }
    return Date(timeIntervalSince1970: Double(run.startedAt) / 1000 + Self.longRun)
  }

  func openWithPin() async -> Bool {
    let before = composer.edits
    let opened = await workspace.openWithPin(on: pin)
    return opened && before == composer.edits && composer.wasNotOpened
  }

  /// For a message that waits in this talk already.
  func openAgain() async {
    await workspace.openAgain(pin: pin)
  }

  /// Both recovery buttons and Return follow the destination of the interrupted tap.
  func submit(
    newThread: Bool = false, confirming warning: PhotoWarning? = nil, withoutOpening: Bool = false
  ) async -> ThreadId? {
    if newThread || composer.retriesInNewThread {
      return await askInNewThread(confirming: warning, withoutOpening: withoutOpening)
    }
    return await sendMessage(confirming: warning, withoutOpening: withoutOpening) ? id : nil
  }

  @ObservationIgnored private var isAsking = false

  /// A second thread with the same bot. What stood in the field at the tap goes there. The Mac may take a while to make
  /// the thread, and what the owner writes or changes meanwhile was not meant by the tap: it stays here, unsent.
  func askInNewThread(confirming warning: PhotoWarning? = nil, withoutOpening: Bool = false) async
    -> ThreadId?
  {
    guard !isAsking, !composer.isLocked, let thread = content.thread,
      maySendPhotos(newThread: true, confirming: warning)
    else { return nil }
    isAsking = true
    defer { isAsking = false }
    let meant = composer.canSend ? composer.typed : nil
    let (task, beside) = (composer.about, composer.isBeside)
    // Before there is a new talk, which would stay behind empty.
    if !withoutOpening, meant != nil, let blocks = composer.blocks(),
      await !composer.isOpen(for: blocks, pin: pin, newThread: true)
    {
      return nil
    }
    do {
      let new = try await workspace.newThread(bot: thread.bot, space: thread.space)
      if let meant, composer.canSend, composer.typed == meant, composer.about == task,
        composer.isBeside == beside
      {
        // Where it could not be sent it is in the field again, and so is the reason.
        guard await composer.send(to: new.id, checked: true) else { return nil }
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
    if reached > Self.page * 4 {
      start = PageStart()
      limit = Self.page
      // What was said since the talk was opened can alone be so much. Then the limit is what it was.
      limitChanged?.finish()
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
    if await !workspace.looked(at: card) { seen.remove(card.id) }
  }

  func status(of card: CardRecord, now: Date) -> CardStatus {
    var status = Timeline.status(
      of: card, content, link: workspace.link, canApprove: workspace.canApprove, now: now)
    status.noOK = workspace.whyNoOK(card)
    status.isTryOut = workspace.isTryOut
    return status
  }
}
