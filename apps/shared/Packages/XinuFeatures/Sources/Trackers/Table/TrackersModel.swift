import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// Which trackers there are. It finds the one that a card means, as a card names its tracker and not the space.
@MainActor @Observable
final class TrackersModel {
  @ObservationIgnored let host: any TrackerHost
  @ObservationIgnored private var request = 0
  private var held: (all: [TrackerListed], purges: Int)?
  private(set) var problem: String?

  init(host: any TrackerHost) { self.host = host }

  /// Nil: nothing was read yet, or something was deleted for good since.
  var all: [TrackerListed]? { held?.purges == host.trackerPurges ? held?.all : nil }

  static func on(_ stage: Stage) -> TrackersModel? {
    guard let host = stage.host as? any TrackerHost else { return nil }
    return stage.lasting("trackers") { TrackersModel(host: host) }
  }

  func load() async {
    guard host.link.isLive else { return }
    request += 1
    let (own, purges) = (request, host.trackerPurges)
    do {
      let answer = try JSONDecoder().decode(
        TrackersAnswer.self, from: await host.read("/trackers"))
      guard own == request, purges == host.trackerPurges, !Task.isCancelled else { return }
      let named = answer.trackers.filter {
        TrackerModel.isSlug($0.space) && TrackerModel.isSlug($0.slug)
      }
      held = (named, purges)
      problem = nil
    } catch is CancellationError {} catch {
      guard own == request, !Task.isCancelled else { return }
      problem = Words.problem(error)
    }
  }

  /// The spaces that keep a tracker of this name.
  func spaces(of slug: Slug) -> [Slug] { (all ?? []).filter { $0.slug == slug }.map(\.space) }

  /// The space of the tracker that a row of a card lies in. Only the row can tell two of one name apart.
  func space(of slug: Slug, record: RecordId?) async -> Slug? {
    if all == nil || spaces(of: slug).count != 1 { await load() }
    let found = spaces(of: slug)
    if found.count == 1 { return found[0] }
    guard let record, TrackerModel.isRecord(record), host.link.isLive else { return nil }
    do {
      let history = try await host.history(of: record, after: nil)
      return history.tracker == slug && TrackerModel.isSlug(history.space) ? history.space : nil
    } catch is CancellationError { return nil } catch {
      problem = Words.problem(error)
      return nil
    }
  }
}
