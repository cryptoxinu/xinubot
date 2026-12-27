import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// Which trackers there are. For a card of an earlier version, which does not name the space, it finds that too.
@MainActor @Observable
final class TrackersModel {
  @ObservationIgnored let host: any TrackerHost
  @ObservationIgnored private var request = 0
  @ObservationIgnored private var known = 0
  @ObservationIgnored private var isReading = false
  @ObservationIgnored private let clock: () -> Date
  private var held: Held?
  private(set) var problem: String?

  private struct Held {
    let all: [TrackerListed]
    let purges: Int
  }

  /// The name under which this device keeps the list.
  private static let listName = "trackers"

  init(host: any TrackerHost, clock: @escaping () -> Date = { Date() }) {
    (self.host, self.clock) = (host, clock)
  }

  /// Nil: nothing was read yet, or something was deleted for good since.
  var all: [TrackerListed]? {
    guard let held, host.isClean(held.purges) else { return nil }
    return held.all
  }

  /// Those that this bot keeps. Where the Mac does not say who keeps one, it stands under no bot: all of them are on the
  /// page of the owner and in the search.
  func all(of bot: Slug?) -> [TrackerListed]? {
    guard let bot else { return all }
    return all?.filter { $0.writers?.contains(bot) ?? false }
  }

  static func on(_ stage: Stage) -> TrackersModel? {
    guard let host = stage.host as? any TrackerHost else { return nil }
    return stage.lasting("trackers") { TrackersModel(host: host) }
  }

  /// Goes up when a row of any tracker changed: the first one makes a tracker, and the last one ends it.
  var news: Int { host.trackerNews.values.reduce(host.jumps, +) }

  func follow() async {
    guard news != known, !isReading else { return }
    await load()
  }

  func load() async {
    if held?.purges != host.purges { held = nil }
    if held == nil { await recall() }
    guard host.link.isLive else { return }
    request += 1
    let own = request
    isReading = true
    defer { if own == request { isReading = false } }
    repeat {
      known = news
      await read(as: own)
    } while own == request && known != news && problem == nil && host.link.isLive
      && !Task.isCancelled
  }

  /// The list as this device kept it, until the Mac has answered.
  private func recall() async {
    let purges = host.purges
    guard let stored = await host.storedList(Self.listName),
      let answer = await stored.opened(as: TrackersAnswer.self), host.isClean(purges), held == nil
    else { return }
    held = Held(all: Self.named(answer), purges: purges)
  }

  private static func named(_ answer: TrackersAnswer) -> [TrackerListed] {
    answer.trackers.filter { TrackerModel.isSlug($0.space) && TrackerModel.isSlug($0.slug) }
  }

  private func read(as own: Int) async {
    do {
      let at = Millis(clock().timeIntervalSince1970 * 1000)
      let read = try await host.readList(Self.listName, at: at) {
        try JSONDecoder().decode(TrackersAnswer.self, from: await host.read("/trackers"))
      }
      guard own == request, read.purges == host.purges, !Task.isCancelled else { return }
      held = Held(all: Self.named(read.list), purges: read.purges)
      problem = nil
    } catch is CancellationError {} catch {
      guard own == request, !Task.isCancelled else { return }
      problem = Words.problem(error)
    }
  }

  /// The spaces that keep a tracker of this name.
  func spaces(of slug: Slug) -> [Slug] { (all ?? []).filter { $0.slug == slug }.map(\.space) }

  /// The space of the tracker that a row of an older card lies in. Its name alone says nothing, even where one space has a
  /// tracker of that name: the one that is meant can be gone. Nil: nobody knows, and the owner is asked.
  func space(of slug: Slug, record: RecordId?) async -> Slug? {
    if all == nil { await load() }
    guard let record, TrackerModel.isRecord(record), host.link.isLive else { return nil }
    do {
      let history = try await host.history(of: record, after: nil)
      return history.tracker == slug && TrackerModel.isSlug(history.space) ? history.space : nil
    } catch is CancellationError { return nil } catch {
      // The row can be gone for good. Its tracker is still in the list.
      return nil
    }
  }
}
