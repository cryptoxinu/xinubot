import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The views that the owner keeps, for every place that shows one, and what the owner does with them. The device key is
/// enough for all of it, and each step says how to take it back.
@MainActor @Observable
final class KeptViewsModel {
  /// Nil: this Mac knows of no such views, so nothing offers to keep one.
  private(set) var views: [KeptView]?
  /// Those that can still be brought back, by their bot.
  private(set) var removed: [Slug: [KeptView]] = [:]
  /// The one that gets another name.
  var renaming: KeptView?
  /// What the daemon is asked to do with these right now.
  private(set) var busy: Set<ViewId> = []
  @ObservationIgnored private let stage: Stage

  init(stage: Stage) { self.stage = stage }

  func follow() async { for await views in stage.host.keptViews() { self.views = views } }

  func view(_ id: ViewId) -> KeptView? { views?.first { $0.id == id } }

  /// The one that was changed last stands first.
  func views(of bot: Slug) -> [KeptView] { views?.filter { $0.bot == bot } ?? [] }

  /// In the order in which they were kept: a tile does not move because something in it changed.
  var onHome: [KeptView] { inPlace { $0.places.home } }

  func pinned(to bot: Slug, in space: Slug) -> [KeptView] {
    inPlace { $0.places.pin && $0.bot == bot && $0.space == space }
  }

  private func inPlace(_ stands: (KeptView) -> Bool) -> [KeptView] {
    (views ?? []).filter(stands).sorted { ($0.keptAt, $0.id) < ($1.keptAt, $1.id) }
  }

  /// By name. A search that has not begun finds none.
  func found(_ search: String) -> [KeptView] {
    let words = search.trimmingCharacters(in: .whitespaces)
    return words.isEmpty ? [] : views?.filter { $0.name.localizedStandardContains(words) } ?? []
  }

  // MARK: What the owner does

  func keep(_ id: ViewId, bot: String) async {
    await step(id, "keep", says: KeptViewWords.kept(bot), undo: Self.removal(id))
  }

  func rename(_ view: KeptView, to name: String) async {
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty, name != view.name else { return }
    await step(
      view.id, "keep", ["name": .string(name)], says: KeptViewWords.renamed(name),
      undo: Self.mutation(view.id, "keep", ["name": .string(view.name)]))
  }

  enum Spot: String { case pin, home, widget }

  func place(_ view: KeptView, _ spot: Spot, _ on: Bool, bot: String) async {
    await step(
      view.id, "places", [spot.rawValue: .bool(on)],
      says: KeptViewWords.placed(view.name, spot, on, bot),
      undo: Self.mutation(view.id, "places", [spot.rawValue: .bool(!on)]))
  }

  /// True when it went, so that the page of it can close.
  @discardableResult
  func remove(_ view: KeptView) async -> Bool {
    let isGone = await send(
      view.id, Self.removal(view.id), says: { _ in KeptViewWords.removed(view.name) },
      undo: { _ in Self.mutation(view.id, "restore") })
    if isGone { await readRemoved(of: view.bot) }
    return isGone
  }

  func restore(_ view: KeptView) async {
    await step(view.id, "restore", says: KeptViewWords.back(view.name), undo: Self.removal(view.id))
    await readRemoved(of: view.bot)
  }

  func makeSimpler(_ id: ViewId) async {
    await send(
      id, Self.mutation(id, "simpler"), says: { _ in KeptViewWords.simpler },
      undo: { rev in rev.map { Self.bringBack(id, to: $0 - 1) } })
  }

  /// True when that version stands now.
  @discardableResult
  func bringBack(_ id: ViewId, rev: Int, from now: Int) async -> Bool {
    await send(
      id, Self.bringBack(id, to: rev), says: { _ in KeptViewWords.broughtBack(rev) },
      undo: { _ in Self.bringBack(id, to: now) })
  }

  /// The list of what was removed is asked for where it is shown, and nothing keeps it.
  func readRemoved(of bot: Slug) async {
    guard views != nil,
      let data = try? await stage.host.read("/views?bot=\(bot)&removed=true"),
      let answer = try? JSONDecoder().decode(KeptViewsAnswer.self, from: data)
    else { return }
    removed[bot] = answer.views
  }

  // MARK: On its way

  private static func mutation(
    _ id: ViewId, _ step: String, _ body: JSONObject = [:]
  ) -> Mutation {
    Mutation(kind: .other, route: "POST /views/\(id)/\(step)", body: body)
  }

  private static func removal(_ id: ViewId) -> Mutation {
    Mutation(kind: .other, route: "DELETE /views/\(id)", body: [:])
  }

  private static func bringBack(_ id: ViewId, to rev: Int) -> Mutation {
    mutation(id, "bring-back", ["rev": .integer(Int64(rev))])
  }

  private func step(
    _ id: ViewId, _ step: String, _ body: JSONObject = [:], says words: String, undo: Mutation
  ) async {
    await send(id, Self.mutation(id, step, body), says: { _ in words }, undo: { _ in undo })
  }

  /// `says` and `undo` hear the revision that stands after it, where the step made one.
  @discardableResult
  private func send(
    _ id: ViewId, _ mutation: Mutation, says: (Int?) -> String, undo: (Int?) -> Mutation?
  ) async -> Bool {
    guard busy.insert(id).inserted else { return false }
    defer { busy.remove(id) }
    do {
      let answer = try await stage.host.now(mutation)
      let rev = try? JSONDecoder().decode(ViewMovedAnswer.self, from: JSONEncoder().encode(answer))
        .rev
      stage.done = DoneLine(says(rev), undo: undo(rev))
      return true
    } catch DaemonError.refused(let body) where body.code == .conflict {
      stage.problem = KeptViewWords.refusal(body) ?? Words.refusal(body.code)
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
    return false
  }
}

extension KeptView {
  /// The card that shows it, for a place that is opened without the talk it was made in.
  var card: CardRecord {
    CardRecord(
      id: cardId, threadId: threadId, state: .open, createdBy: .bot,
      body: .view(ViewCard(viewId: id, rev: rev)))
  }
}
