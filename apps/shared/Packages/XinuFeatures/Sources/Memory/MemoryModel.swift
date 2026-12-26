import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// What the bots of a space know, or one of them. It is read while the page is open and kept nowhere on this device.
@MainActor @Observable
final class MemoryModel {
  /// Whose memory is shown.
  struct Scope: Hashable {
    var bot: Slug?
    var space: Slug
  }

  /// The last change made here, until the next one.
  enum Done: Equatable {
    case forgot(String, TombstoneId)
    case shown(String, change: String)
    case added(AddedThing)
  }

  private(set) var scope: Scope
  private(set) var items: [KnownThing] = []
  /// Words of other parts of the app, each with its own way back.
  private(set) var lines: [KnownLine] = []
  /// Where the next page begins. Nil on the last one.
  private(set) var next: String?
  private(set) var isLoaded = false
  /// Why there is nothing to show, or no more.
  private(set) var problem: String?
  private(set) var found: KnownFound?
  private(set) var done: Done?
  var words = ""
  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let stage: Stage

  init(bot: Slug?, space: Slug, workspace: Workspace, stage: Stage) {
    scope = Scope(bot: bot, space: space)
    self.workspace = workspace
    self.stage = stage
  }

  private var search: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
  var isSearching: Bool { !search.isEmpty }

  func look(at new: Scope) async {
    guard new != scope else { return }
    scope = new
    (items, lines, next, found, done) = ([], [], nil, nil, nil)
    isLoaded = false
    problem = nil
    await read()
  }

  /// All that was on the page before, and at least its first part.
  func read() async {
    let asked = scope
    do {
      var all: [KnownThing] = []
      var lines: [KnownLine] = []
      var next: String?
      repeat {
        let page = try await workspace.known(in: asked.space, by: asked.bot, before: next)
        if next == nil { lines = page.lines ?? [] }
        all += page.items
        next = page.next
      } while next != nil && all.count < items.count
      guard asked == scope else { return }
      (items, self.lines, self.next) = (all, lines, next)
      isLoaded = true
      problem = nil
      if isSearching { await find() }
    } catch is CancellationError {} catch { fail(error, asked) }
  }

  func more() async {
    guard let next else { return }
    let asked = scope
    do {
      let page = try await workspace.known(in: asked.space, by: asked.bot, before: next)
      // Another read may have come first.
      guard asked == scope, next == self.next else { return }
      let there = Set(items.map(\.ref))
      items += page.items.filter { !there.contains($0.ref) }
      self.next = page.next
      problem = nil
    } catch is CancellationError {} catch { fail(error, asked) }
  }

  /// Also what was said in the talks. An empty field shows the list again.
  func find() async {
    let (asked, words) = (scope, search)
    guard !words.isEmpty else {
      found = nil
      return
    }
    do {
      let answer = try await workspace.find(words, in: asked.space, by: asked.bot)
      guard asked == scope, words == search else { return }
      found = answer
      problem = nil
    } catch is CancellationError {} catch { fail(error, asked) }
  }

  private func fail(_ error: any Error, _ asked: Scope) {
    if asked == scope { problem = Words.problem(error) }
  }

  // MARK: Changes

  func forget(_ thing: KnownThing) async {
    await change { .forgot(thing.value, try await self.workspace.forget([thing.ref])) }
  }

  func bringBack(_ forgotten: TombstoneId) async {
    await change {
      try await self.workspace.bringBack(forgotten)
      return nil
    }
  }

  func show(_ thing: KnownThing, to whom: KnownBy) async {
    await change {
      .shown(thing.value, change: try await self.workspace.show([thing.ref], to: whom))
    }
  }

  func undo() async {
    switch done {
    case .forgot(_, let tombstone): await bringBack(tombstone)
    case .shown(_, let id):
      await change {
        try await self.workspace.undoShow(id)
        return nil
      }
    case .added, nil: break
    }
  }

  func undo(_ line: KnownLine) async {
    await change {
      try await self.workspace.undo(line)
      return nil
    }
  }

  /// `bot` is the one that reads it when the page shows the memory of all.
  func add(_ words: String, by bot: Slug) async -> Bool {
    let scope = scope
    return await change {
      .added(
        try await self.workspace.add(
          words, in: scope.space, for: scope.bot ?? bot, knownBy: scope.bot == nil ? .every : nil))
    }
  }

  @discardableResult
  private func change(_ act: @MainActor () async throws -> Done?) async -> Bool {
    do { done = try await act() } catch {
      stage.problem = Words.problem(error)
      return false
    }
    await read()
    return true
  }
}
