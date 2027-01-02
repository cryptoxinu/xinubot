import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The ways to the trackers from the rest of the app: a card on two pages, and the search over all bots.
enum TrackerPlaces {
  static let symbol = "tablecells"
  static let card = "What your bots keep track of"
  static func card(_ bot: String) -> String { "What \(bot) keeps track of" }

  static func symbol(_ tracker: TrackerListed) -> String {
    tracker.slug == TripsSurface.tracker ? "airplane" : symbol
  }

  /// "Personal · 12 rows".
  static func line(_ tracker: TrackerListed) -> String {
    let space = Words.space(tracker.space)
    return tracker.rows == 1
      ? String(localized: "\(space) \u{B7} 1 row")
      : String(localized: "\(space) \u{B7} \(tracker.rows) rows")
  }

  static func route(_ tracker: TrackerListed) -> SurfaceRoute {
    tracker.slug == TripsSurface.tracker
      ? SurfaceRoute(surface: TripsSurface.id, parameters: ["space": tracker.space])
      : SurfaceRoute(
        surface: TrackerSurface.id,
        parameters: TrackerSurface.parameters(tracker.slug, tracker.space, nil))
  }
}

/// What the search over all bots finds of the trackers.
struct TrackersFound: Equatable {
  /// The page with all of them was meant.
  var hasList = false
  var trackers: [TrackerListed] = []
  var isEmpty: Bool { !hasList && trackers.isEmpty }
}

extension TrackersModel {
  /// By name. A search that has not begun finds none.
  func found(_ search: String) -> TrackersFound {
    let words = search.trimmingCharacters(in: .whitespaces)
    guard !words.isEmpty else { return TrackersFound() }
    return TrackersFound(
      hasList: String(localized: "Trackers").localizedStandardContains(words),
      trackers: (all ?? []).filter { Words.space($0.slug).localizedStandardContains(words) })
  }
}

/// These rows on the phone.
struct FoundTrackers: View {
  let found: TrackersFound
  let go: (Place) -> Void

  var body: some View {
    if found.hasList {
      row(
        "Trackers", TrackerPlaces.card, TrackerPlaces.symbol, TrackersSurface.route(),
        id: "found.trackers")
    }
    ForEach(found.trackers, id: \.name) { tracker in
      row(
        Words.space(tracker.slug), TrackerPlaces.line(tracker), TrackerPlaces.symbol(tracker),
        TrackerPlaces.route(tracker), id: "found.tracker.\(tracker.name)")
    }
  }

  private func row(
    _ title: String, _ line: String, _ symbol: String, _ route: SurfaceRoute, id: String
  ) -> some View {
    Button {
      go(.surface(route))
    } label: {
      ListRow(Text(verbatim: title), line: Text(verbatim: line)) { Tile(symbol) }
    }
    .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
    .accessibilityIdentifier(id)
  }
}

/// The same in the sidebar of the Mac, where a row bears the face of the bot that keeps the tracker.
struct FoundSideTrackers: View {
  let found: TrackersFound
  let roster: RosterModel
  let desk: Desk

  var body: some View {
    if found.hasList {
      row(
        .app, "Trackers", TrackerPlaces.card, TrackersSurface.route(), id: "found.trackers")
    }
    ForEach(found.trackers, id: \.name) { tracker in
      row(
        tracker.writers?.lazy.compactMap { roster.entry($0)?.face }.first ?? .app,
        Words.space(tracker.slug), TrackerPlaces.line(tracker), TrackerPlaces.route(tracker),
        id: "found.tracker.\(tracker.name)")
    }
  }

  private func row(
    _ face: BotFace, _ title: String, _ line: String, _ route: SurfaceRoute, id: String
  ) -> some View {
    let isOpen = desk.spot == .page(.surface(route))
    return Button {
      desk.go(to: .surface(route))
    } label: {
      SideRow(face, title: title, state: .idle, line: line, rank: .plain, time: nil)
    }
    .buttonStyle(HoverStyle(.row, isOpen: isOpen))
    .padding(.horizontal, Space.s)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isOpen ? .isSelected : [])
    .accessibilityIdentifier(id)
  }
}
