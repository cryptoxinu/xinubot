import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The day on one screen, as the Mac puts it together. The last one is kept, so that it is there with no network. What
/// the owner answers shows on its row at once, also when the answer was given in a talk.
@MainActor @Observable
final class TodayModel {
  /// How a row stands that has its answer.
  enum Mark: Equatable {
    case said(String)
    /// It is on this device, and the Mac does not know yet.
    case waits(String)
    case refused(String)

    /// The row takes no other answer now.
    var isOver: Bool { if case .refused = self { false } else { true } }
  }

  private(set) var today: Today?
  private(set) var problem: String?
  /// This device rings for reminders by itself, so they come without the Mac.
  private(set) var holdsReminders = false

  private struct Sent: Equatable {
    let id: String
    let act: TodayAct
    let refusal: String?
  }
  private var waiting: [TodayAct.Key: Sent] = [:]
  private var refused: [TodayAct.Key: Sent] = [:]
  /// The Mac has it, and the day was not read since.
  private var settled: [TodayAct.Key: TodayAct] = [:]

  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var isStale = false

  init(workspace: Workspace) { self.workspace = workspace }

  func follow() async {
    let kept = try? await workspace.store.today()
    if today == nil { today = kept }
    await withTaskGroup { group in
      group.addTask {
        for await items in self.workspace.store.observeOutbox() { await self.take(items) }
      }
      // What is due today is another thing tomorrow, and no event says so.
      group.addTask {
        let days = NotificationCenter.default.notifications(named: .NSCalendarDayChanged)
        for await _ in days.map({ _ in }) { await self.load() }
      }
    }
  }

  // MARK: Reading

  /// One request at a time. News that comes meanwhile asks once more, so the last answer is never older than the news.
  func load() async {
    if let reading {
      isStale = true
      return await reading.value
    }
    let task = Task {
      repeat {
        isStale = false
        await read()
      } while isStale
      reading = nil
    }
    reading = task
    await task.value
  }

  /// Whether this device can ring for the next reminders with no Mac.
  func lookAtNotices() async {
    holdsReminders = await workspace.notices.pending().contains {
      $0.hasPrefix(FiringNotice.prefix)
    }
  }

  private func read() async {
    guard workspace.link.isLive else { return }
    // An answer that comes while this is on its way may not be in it.
    let before = Set(settled.keys)
    do {
      let asked = try await workspace.store.link()
      let new: Today = try await workspace.load("/today")
      withAnimation(today == nil ? nil : Motion.calm(Motion.settle)) {
        settled = settled.filter { !before.contains($0.key) }
        today = new
      }
      problem = nil
      try await workspace.store.keepToday(new, asked: asked)
    } catch is CancellationError {} catch {
      problem = Words.problem(error)
      // What was removed on the Mac is gone from what is kept, and so from here.
      today = try? await workspace.store.today()
    }
  }

  // MARK: Answers

  private func take(_ items: [OutboxItem]) {
    var (waiting, refused) = ([TodayAct.Key: Sent](), [TodayAct.Key: Sent]())
    for item in items {
      guard let act = TodayAct(item.mutation) else { continue }
      switch item.state {
      case .queued, .sending: waiting[act.key] = Sent(id: item.id, act: act, refusal: nil)
      case .refused:
        refused[act.key] = Sent(
          id: item.id, act: act, refusal: Words.refusal(item.lastError ?? .unknown("")))
      case .expired, .held:
        refused[act.key] = Sent(id: item.id, act: act, refusal: "Not sent. Nothing was done.")
      case .accepted, .kept: break
      }
    }
    let gone = self.waiting.filter { waiting[$0.key]?.id != $0.value.id }
    for (key, sent) in gone where sent.act.ends && refused[key]?.id != sent.id {
      settled[key] = sent.act
    }
    for key in refused.keys { settled[key] = nil }
    (self.waiting, self.refused) = (waiting, refused)
    if !gone.isEmpty { Task { await load() } }
  }

  func mark(_ row: TodayRow) -> Mark? {
    let keys = TodayAct.keys(of: row)
    if let sent = keys.lazy.compactMap({ self.waiting[$0] }).first {
      if !workspace.link.isLive { return .waits("\(sent.act.words). Waiting to send") }
      if sent.act.ends { return .said(sent.act.words) }
    }
    if let act = keys.lazy.compactMap({ self.settled[$0] }).first { return .said(act.words) }
    return keys.lazy.compactMap({ self.refused[$0]?.refusal }).first.map(Mark.refused)
  }

  func repair(_ choice: NoticedChoice, on row: TodayRow, _ stage: Stage) async {
    guard let on = row.on, let find = on.findId, let line = choice.line,
      NoticedAct.known.contains(choice.act)
    else { return }
    let action = FindModule.said(
      .yes, choice.act, line: line, of: find, thread: on.threadId, card: on.cardId)
    await send(action, says: choice.label, undo: nil, stage)
  }

  func act(_ action: TodayAction, on row: TodayRow, _ stage: Stage) async {
    guard let mutation = TodayAct.mutation(action, on: row) else { return }
    await send(
      mutation, says: TodayWords.did(action, row), undo: TodayAct.undo(action, on: row), stage)
  }

  /// What the bot noticed is wrong. It goes with all that was prepared for it, and does not come again.
  func notRight(_ row: TodayRow, _ stage: Stage) async {
    guard let on = row.on, let mutation = TodayAct.notRight(on) else { return }
    await send(
      mutation, says: "“\(row.title)” was not right. It is gone.",
      undo: TodayAct.undo(.done, on: row), stage)
  }

  /// Of all that this work finds from now on. What is there already stays.
  func hear(_ word: AttentionWord, of item: String, _ stage: Stage) async {
    let isLess = word != .more
    await send(
      TodayAct.attention(word, item),
      says: isLess ? "You will hear less like this." : "You will hear of this as before.",
      undo: TodayAct.attention(isLess ? .more : .less, item), stage)
  }

  private func send(_ mutation: Mutation, says words: String, undo: Mutation?, _ stage: Stage) async
  {
    guard let act = TodayAct(mutation) else { return }
    if act.ends { settled[act.key] = act }
    do {
      if let old = refused[act.key] { try await stage.host.discard(old.id) }
      try await stage.host.queue(mutation)
    } catch {
      settled[act.key] = nil
      stage.problem = Words.problem(error)
      return
    }
    if await stage.say(DoneLine(words, undo: undo), whenHeard: mutation) { await load() }
  }
}
