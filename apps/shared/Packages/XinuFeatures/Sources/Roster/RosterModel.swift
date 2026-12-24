import Foundation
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
    public let face: BotLook
    /// Newest first.
    public let threads: [ThreadSummary]
    public var id: Slug { bot.slug }

    var newest: ThreadSummary? { threads.first }
    var isUnread: Bool { threads.contains(where: \.unread) }
    var waiting: Int { threads.reduce(0) { $0 + $1.waiting } }
    /// The thread that a tap opens: the one that needs the owner, else the newest.
    var toOpen: ThreadSummary? { threads.first { $0.waiting > 0 } ?? newest }
    var working: RunStatus? {
      threads.first { $0.run?.isActive == true && $0.run?.needs == nil }?.run
    }
  }

  public struct Section: Identifiable, Equatable {
    public let id: String
    public let name: String?
    public let entries: [Entry]
  }

  public let workspace: Workspace
  public private(set) var sections: [Section] = []
  public private(set) var hidden: [Entry] = []
  public private(set) var isLoaded = false
  public private(set) var threads: [ThreadId: ThreadSummary] = [:]
  /// Another device changed the list at the same moment.
  public var lostChange = false
  private var content = RosterContent()

  public init(workspace: Workspace) { self.workspace = workspace }

  public func follow() async {
    await withTaskGroup { group in
      group.addTask {
        for await content in await self.workspace.store.observeRoster() { await self.take(content) }
      }
      group.addTask {
        for await key in await self.workspace.ownerState.lost where key == .roster {
          await self.lose()
        }
      }
    }
  }

  private func lose() { lostChange = true }

  func take(_ new: RosterContent) {
    content = new
    threads = Dictionary(new.threads.map { ($0.id, $0) }) { $1 }
    let byBot = Dictionary(grouping: new.threads, by: \.thread.bot)
    let entries = new.bots.filter { $0.state != .archived }
      .map { Entry(bot: $0, face: BotLook($0), threads: byBot[$0.slug] ?? []) }
    let result = Self.arrange(entries, new.roster)
    if isLoaded {
      withAnimation(Motion.settle) { (sections, hidden) = result }
    } else {
      (sections, hidden) = result
    }
    isLoaded = true
  }

  static func arrange(_ entries: [Entry], _ roster: Roster) -> ([Section], [Entry]) {
    let hidden = Set(roster.hidden)
    let shown = entries.filter { !hidden.contains($0.id) }
    // The latest talk is on top; a bot without one keeps its place below.
    let ordered = shown.enumerated().sorted { a, b in
      let (left, right) = (moment(a.element), moment(b.element))
      return left == right ? a.offset < b.offset : left > right
    }
    .map(\.element)
    var left = Dictionary(ordered.map { ($0.id, $0) }) { $1 }
    var sections: [Section] = []
    func add(_ id: String, _ name: String?, _ entries: [Entry]) {
      for entry in entries { left[entry.id] = nil }
      if !entries.isEmpty { sections.append(Section(id: id, name: name, entries: entries)) }
    }
    let pinned = roster.pinned.compactMap { left[$0] }
    guard !roster.sections.isEmpty else {
      for entry in pinned { left[entry.id] = nil }
      add("rest", nil, pinned + ordered.filter { left[$0.id] != nil })
      return (sections, entries.filter { hidden.contains($0.id) })
    }
    add("pinned", nil, pinned)
    for section in roster.sections {
      let members = Set(section.bots)
      add(
        "section.\(section.id)", section.name,
        ordered.filter { members.contains($0.id) && left[$0.id] != nil })
    }
    add("rest", "Others", ordered.filter { left[$0.id] != nil })
    return (sections, entries.filter { hidden.contains($0.id) })
  }

  private static func moment(_ entry: Entry) -> Millis {
    entry.newest.map { $0.last?.createdAt ?? $0.thread.createdAt } ?? 0
  }

  public func face(of thread: ThreadId) -> BotLook {
    guard let slug = threads[thread]?.thread.bot else { return .app }
    return content.bots.first { $0.slug == slug }.map(BotLook.init)
      ?? BotLook(slug: slug, name: Words.space(slug))
  }

  public var faces: [BotLook] { content.bots.map(BotLook.init) }

  public func siblings(of thread: ThreadId) -> [ThreadSummary] {
    guard let bot = threads[thread]?.thread.bot else { return [] }
    return content.threads.filter { $0.thread.bot == bot }
  }

  // MARK: Pin and hide

  func isPinned(_ bot: Slug) -> Bool { content.roster.pinned.contains(bot) }

  func pin(_ bot: Slug, _ on: Bool) async {
    await change { roster in
      roster.pinned.removeAll { $0 == bot }
      if on { roster.pinned.append(bot) }
    }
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

  func newThread(with bot: BotRecord, in space: Slug) async throws -> ThreadId {
    try await workspace.newThread(bot: bot.slug, space: space).id
  }
}
