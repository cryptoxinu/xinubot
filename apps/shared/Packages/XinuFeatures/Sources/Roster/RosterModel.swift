import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The bots in the order the owner gave them, each with what happens in its threads.
@MainActor @Observable
public final class RosterModel {
  public struct Entry: Identifiable, Equatable {
    public let bot: BotRecord
    public let face: BotFace
    /// The talks of the list, newest first.
    public let threads: [ThreadSummary]
    /// They come back by themselves, and what waits in them waits all the same.
    public let asleep: [ThreadSummary]
    /// Where the bot worked on an answer for another talk.
    public let asides: [ThreadSummary]
    /// Those that the owner put away.
    public let away: [ThreadSummary]
    /// What waits for the owner, the oldest first.
    public let needs: [CardRecord]
    public let isPinned: Bool
    public var id: Slug { bot.slug }

    init(
      _ bot: BotRecord, _ threads: [ThreadSummary], away: [ThreadSummary] = [],
      needs: [CardRecord] = [], isPinned: Bool = false
    ) {
      (self.bot, face) = (bot, BotFace(bot))
      (self.needs, self.isPinned, self.away) = (needs, isPinned, away)
      asides = threads.filter(\.isAside)
      asleep = threads.filter { !$0.isAside && $0.thread.asleepUntil != nil }
      self.threads = threads.filter { !$0.isAside && $0.thread.asleepUntil == nil }
    }

    var newest: ThreadSummary? { threads.first }
    var isUnread: Bool { threads.contains(where: \.unread) }
    /// The thread that a tap opens: the one that needs the owner, else the newest.
    var toOpen: ThreadSummary? { all.first { $0.waiting > 0 } ?? newest }
    var run: RunStatus? { all.first { $0.run?.isActive == true }?.run }
    private var all: [ThreadSummary] { threads + asleep + asides }
  }

  /// The one line of a row, and how loud it is.
  public struct Line: Equatable, Sendable {
    public enum Rank: Sendable { case plain, unread, needs }
    public let words: String
    public let rank: Rank
    /// It holds an address or an amount that the owner has to see whole.
    var isWhole = false
  }

  public let workspace: Workspace
  /// What is still to be done before the bots can work.
  let setUp = SetUpModel()
  /// The first three that the owner pinned stand large on top.
  public private(set) var pinned: [Entry] = []
  /// All others: the rest of the pinned ones, then the latest talk first.
  public private(set) var others: [Entry] = []
  public private(set) var hidden: [Entry] = []
  public private(set) var isLoaded = false
  /// The list came from the Mac at least once, so when it is empty there are no bots.
  public var isKnown: Bool { content.isRead }
  public private(set) var threads: [ThreadId: ThreadSummary] = [:]
  /// How many things the owner wrote in talks that the backup did not have.
  public private(set) var leftOver = 0
  /// Another device changed the list at the same moment.
  public var lostChange = false
  private var content = RosterContent()
  /// Bots whose work went well a moment ago.
  private var ended: Set<Slug> = []
  static let large = 3
  private static let smile: Duration = .milliseconds(3400)

  /// What the bots may do without asking.
  let access: AccessModel
  /// What waits for a yes. It outlives a page, for a decision is sent only when the time to take it back is over.
  let suggestions: Suggestions
  /// The day, for its page and for the line beside the bots.
  let today: TodayModel

  public init(workspace: Workspace) {
    self.workspace = workspace
    access = AccessModel(workspace: workspace)
    suggestions = Suggestions(workspace: workspace)
    today = TodayModel(workspace: workspace)
  }

  public func follow() async {
    await withTaskGroup { group in
      group.addTask {
        for await content in self.workspace.store.observeRoster() { await self.take(content) }
      }
      group.addTask {
        for await left in self.workspace.store.observeLeftOvers() { await self.count(left) }
      }
      group.addTask { await self.today.follow() }
      group.addTask {
        for await key in await self.workspace.ownerState.lost where key == .roster {
          await self.lose()
        }
      }
    }
  }

  private func lose() { lostChange = true }
  private func count(_ left: [LeftOver]) { leftOver = left.count }

  func take(_ new: RosterContent) {
    noteEnds(from: content, to: new)
    content = new
    threads = Dictionary((new.away + new.threads).map { ($0.id, $0) }) { $1 }
    let byBot = Dictionary(grouping: new.threads, by: \.thread.bot)
    let away = Dictionary(grouping: new.away, by: \.thread.bot)
    let needs = Dictionary(grouping: new.waiting) { threads[$0.threadId]?.thread.bot }
    let isPinned = Set(new.roster.pinned)
    let entries = new.bots.filter { $0.state != .archived }
      .map {
        Entry(
          $0, byBot[$0.slug] ?? [], away: away[$0.slug] ?? [], needs: needs[$0.slug] ?? [],
          isPinned: isPinned.contains($0.slug))
      }
    let result = Self.arrange(entries, new.roster)
    if isLoaded {
      withAnimation(Motion.calm(Motion.settle)) { (pinned, others, hidden) = result }
    } else {
      (pinned, others, hidden) = result
    }
    isLoaded = true
  }

  /// A run that was going and is now done makes its bot smile for a moment.
  private func noteEnds(from old: RosterContent, to new: RosterContent) {
    let going = Set(old.threads.compactMap { $0.run?.isActive == true ? $0.run?.id : nil })
    for thread in new.threads {
      guard let run = thread.run, run.state == .succeeded, going.contains(run.id) else { continue }
      let bot = thread.thread.bot
      ended.insert(bot)
      Task {
        try? await Task.sleep(for: Self.smile)
        ended.remove(bot)
      }
    }
  }

  // MARK: What a bot does

  /// Some bot does something that can be watched. One that waits for the owner does not.
  var isAtWork: Bool {
    content.threads.contains { $0.run?.isActive == true && $0.run?.needs == nil }
  }

  /// The number of things in "Needs you". Every place that shows a number shows this one.
  public var needsCount: Int { content.waiting.count }
  /// The one card that offers to sign those permissions again that end soon.
  var renewal: CardRecord? {
    content.waiting.first { if case .grantRenewal = $0.body { true } else { false } }
  }
  /// What a bot cannot go on without stands first, then what only waits. Of one kind the first to run out is on top.
  public var needs: [CardRecord] {
    content.waiting.sorted {
      (Self.rank($0), $0.endsAt ?? .max, $0.id) < (Self.rank($1), $1.endsAt ?? .max, $1.id)
    }
  }

  /// Never guess between two requests in a run. A card can expire before its update arrives.
  func waitingApproval(for run: RunId, in thread: ThreadId) -> CardId? {
    guard workspace.link.isLive else { return nil }
    let now = workspace.now().millis
    let waiting = content.waiting.filter {
      $0.threadId == thread && $0.runId == run && $0.state == .open && ($0.endsAt ?? .max) > now
    }
    guard waiting.count == 1, let card = waiting.first, content.pendingApprovals.contains(card.id)
    else { return nil }
    return card.id
  }

  private static let order: [CardKind] = [
    .approval, .challenge, .signIn, .screenHelp, .question, .secretForm, .files, .redactReview,
    .fileHandoff, .draft, .reminder, .digest, .proposal, .mandate, .errand, .call,
    .grantRenewal, .find, .notice,
  ]
  private static func rank(_ card: CardRecord) -> Int {
    order.firstIndex { $0.rawValue == card.kind } ?? order.count
  }
  public var earlier: [CardRecord] { content.earlier }

  static let recently: TimeInterval = 7 * 24 * 60 * 60
  /// What ran out in the last week. A draft does not say when it did, so it stays for as long as this device has it.
  func ranOut(now: Date) -> [CardRecord] {
    content.ranOut.filter { card in
      card.endsAt.map { now.timeIntervalSince(Date(millis: $0)) < Self.recently } ?? true
    }
  }

  /// Puts a request into the empty field of the talk of a card that ran out. What the owner has begun to write there
  /// stays.
  func prepareToAsk(about card: CardRecord) async {
    guard let there = try? await workspace.store.composer(card.threadId).text,
      there.text.isEmpty, there.attachments.isEmpty
    else { return }
    let words = NeedWords.askAgain(card, now: workspace.now())
    await workspace.ownerState.type(
      UnsentText(text: words, ranges: [], attachments: []), in: card.threadId)
  }

  /// The bots that need the owner, each once.
  public var needing: [BotFace] {
    var seen: Set<Slug> = []
    return needs.compactMap { card in
      let face = face(of: card.threadId)
      return seen.insert(face.slug).inserted ? face : nil
    }
  }

  /// Those that the owner put away, by name.
  var archived: [BotRecord] {
    content.bots.filter { $0.state == .archived }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  func archived(matching search: String) -> [BotRecord] {
    let words = search.trimmingCharacters(in: .whitespaces)
    return archived.filter { words.isEmpty || $0.name.localizedStandardContains(words) }
  }

  /// All that are not archived, in the order of the list.
  var entries: [Entry] { pinned + others + hidden }

  func entry(_ bot: Slug) -> Entry? { entries.first { $0.id == bot } }

  func state(_ entry: Entry) -> AvatarState {
    AvatarState(
      bot: entry.bot, needsOwner: !entry.needs.isEmpty, run: entry.run,
      ended: ended.contains(entry.id), link: workspace.link)
  }

  func state(of thread: ThreadId) -> AvatarState {
    threads[thread].flatMap { entry($0.thread.bot) }.map(state) ?? .idle
  }

  func line(_ entry: Entry) -> Line {
    if let card = entry.needs.first {
      return Line(
        words: NeedWords.whole(card), rank: .needs, isWhole: NeedWords.namesPlace(card))
    }
    let rank: Line.Rank = entry.isUnread ? .unread : .plain
    if workspace.link.isLive, let run = entry.run {
      return Line(words: WorkingLine.words(run), rank: .plain)
    }
    guard let last = entry.newest?.last else { return Line(words: "Ready", rank: .plain) }
    let words = BotRow.preview(last)
    // Another bot was called into the talk, and the row is not that one's.
    if last.isOfGuest, let guest = last.guest, guest != entry.id {
      return Line(words: "\(name(of: guest)): \(words)", rank: rank)
    }
    return Line(words: last.role == .owner ? "You: \(words)" : words, rank: rank)
  }

  static func arrange(
    _ entries: [Entry], _ roster: Roster
  ) -> (pinned: [Entry], others: [Entry], hidden: [Entry]) {
    let hidden = Set(roster.hidden)
    let shown = entries.filter { !hidden.contains($0.id) }
    let byId = Dictionary(shown.map { ($0.id, $0) }) { $1 }
    var isPinned = Set<Slug>()
    let pinned = roster.pinned.compactMap { byId[$0] }.filter { isPinned.insert($0.id).inserted }
    // The latest talk is on top; a bot without one keeps its place below.
    let rest = shown.filter { !isPinned.contains($0.id) }.enumerated().sorted { a, b in
      let (left, right) = (moment(a.element), moment(b.element))
      return left == right ? a.offset < b.offset : left > right
    }
    .map(\.element)
    return (
      Array(pinned.prefix(large)), pinned.dropFirst(large) + rest,
      entries.filter { hidden.contains($0.id) }
    )
  }

  private static func moment(_ entry: Entry) -> Millis {
    entry.newest.map { $0.last?.createdAt ?? $0.thread.createdAt } ?? 0
  }

  public func face(of thread: ThreadId) -> BotFace {
    guard let slug = threads[thread]?.thread.bot else { return .app }
    return content.bots.first { $0.slug == slug }.map(BotFace.init)
      ?? BotFace(slug: slug, name: Words.space(slug))
  }

  /// Also of a bot that is archived, and the words of its slug when it is gone.
  func name(of bot: Slug) -> String {
    content.bots.first { $0.slug == bot }?.name ?? Words.space(bot)
  }

  public var faces: [BotFace] { content.bots.map(BotFace.init) }
  public var bots: [BotRecord] { content.bots }

  /// The talks with the bot of this one, those on top first. What sleeps or is put away is on the page of the bot.
  public func siblings(of thread: ThreadId) -> [ThreadSummary] {
    guard let bot = threads[thread]?.thread.bot else { return [] }
    let all = content.threads.filter {
      $0.thread.bot == bot && !$0.isAside && $0.thread.asleepUntil == nil
    }
    return all.filter { $0.thread.pinnedAt != nil } + all.filter { $0.thread.pinnedAt == nil }
  }

  // MARK: Pin and hide

  func pin(_ bot: Slug, _ on: Bool) async {
    await change { roster in
      roster.pinned.removeAll { $0 == bot }
      if on { roster.pinned.append(bot) }
    }
  }

  func place(_ bot: Slug, at target: Slug) async {
    guard canPlace(bot, at: target) else { return }
    await change { $0.place(bot, at: target) }
  }

  func hide(_ bot: Slug, _ on: Bool) async {
    await change { roster in
      roster.hidden.removeAll { $0 == bot }
      if on {
        roster.hidden.append(bot)
        roster.pinned.removeAll { $0 == bot }
      }
    }
  }

  private func change(_ edit: (inout Roster) -> Void) async {
    var content = content
    edit(&content.roster)
    // It moves at once. A refusal brings back what the daemon holds.
    take(content)
    guard let value = try? workspace.json(content.roster) else { return }
    await workspace.ownerState.put(.roster, value)
  }

  /// The bot that keeps the house: the owner's first one, wherever it stands in the list.
  var keeper: Entry? { entries.first { $0.bot.primary } }

  /// The newest talk with a bot, or its first one.
  func talk(with entry: Entry) async throws -> ThreadId {
    if let newest = entry.newest { return newest.id }
    let spaces = entry.bot.spaces
    return try await newThread(
      with: entry.bot, in: spaces.contains("personal") ? "personal" : spaces.first ?? "personal")
  }

  func newThread(with bot: BotRecord, in space: Slug) async throws -> ThreadId {
    try await workspace.newThread(bot: bot.slug, space: space).id
  }

  /// The talk with a bot that opens for a tap: the one that is there, or a new one. Nil for a bot that is in no space.
  func talk(with entry: Entry) async throws -> ThreadId? {
    if let thread = entry.toOpen { return thread.id }
    guard let space = entry.bot.spaces.first else { return nil }
    return try await newThread(with: entry.bot, in: space)
  }

}
