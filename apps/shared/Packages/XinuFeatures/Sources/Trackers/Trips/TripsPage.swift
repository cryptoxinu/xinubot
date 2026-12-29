import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Every journey, the next one first: its parts in the order in which they happen, each on the clock of its own place.
enum TripsSurface: Surface {
  static let id = "trips"
  static let opensAsPage = true
  /// The tracker in which the parts of every trip lie.
  static let tracker: Slug = "trips"

  /// `trip` is the name of the one to show first.
  static func open(space: Slug? = nil, trip: String? = nil, record: RecordId? = nil)
    -> ActionEffect
  {
    var all: [String: String] = [:]
    all["space"] = space
    all["trip"] = trip
    all["record"] = record
    return .open(surface: id, all)
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    TrackerFinder(
      slug: tracker, asked: parameters["space"], record: parameters["record"],
      stage: context.stage
    ) { TripsPage(model: $0, stage: context.stage, trip: parameters["trip"]) }
  }
}

struct TripsPage: View {
  let model: TrackerModel
  let stage: Stage
  /// Only this one is shown until the owner asks for the others.
  @State private var trip: String?
  @State private var showsOver = false

  init(model: TrackerModel, stage: Stage, trip: String? = nil) {
    self.model = model
    self.stage = stage
    _trip = State(initialValue: trip.map(TrackerOrder.folded))
  }

  var body: some View {
    SidePage("Trips", id: TripsSurface.id, isList: true) {
      if let copy = model.copy {
        VStack(alignment: .leading, spacing: Space.xl) {
          TrackerStanding(model: model)
          if copy.rows.isEmpty {
            empty
          } else if let shown = model.shown {
            trips(copy, shown.trips)
          } else {
            ComingRows("Putting your trips in order")
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.page).padding(.top, Space.s)
      } else if model.isGone {
        empty
      } else if !model.host.link.isLive {
        TrackerAway()
      } else if let problem = model.problem {
        TrackerProblem(words: problem) { Task { await model.load() } }
      } else {
        ComingRows("Reading your trips")
      }
    } tools: {
      RoundButton("Read again", "arrow.clockwise", id: "trips.refresh") {
        Task { await model.load() }
      }
      .disabled(!model.host.link.isLive || model.isReading)
    }
    .modifier(ReadsTracker(model: model, stage: stage))
  }

  private var empty: some View {
    Hero(
      .app, title: Text("Nothing here yet"),
      line: Text("Flights, rooms and cars show up here as your bots find them.")
    )
    .padding(.top, Space.xl).accessibilityIdentifier("trips.empty")
  }

  @ViewBuilder private func trips(_ copy: TrackerCopy, _ all: TrackerShown.Trips) -> some View {
    let (ahead, over) = (all.ahead, all.over)
    if let one = (ahead + over).first(where: { $0.id == trip }) {
      TripView(trip: one, next: all.next[one.id], open: open)
      if ahead.count + over.count > 1 {
        QuietAction(to: Text("All trips"), id: "trips.all") { trip = nil }
      }
    } else {
      if ahead.isEmpty {
        Text("No trip lies ahead.").font(Letters.message).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("trips.none_ahead")
      }
      ForEach(ahead) { TripView(trip: $0, next: all.next[$0.id], open: open) }
      if !over.isEmpty {
        if showsOver {
          ForEach(over) { TripView(trip: $0, next: all.next[$0.id], open: open) }
        } else {
          QuietAction(to: Text("Earlier trips"), id: "trips.over") { showsOver = true }
        }
      }
    }
    if copy.head.gaps == nil {
      Text("Your Mac did not check whether everything fits together. Update it to see that here.")
        .font(Letters.second).foregroundStyle(Tint.text2).accessibilityIdentifier("trips.unchecked")
    }
    if copy.unread > 0 {
      Text("\(copy.unread) more bookings are only on your Mac.")
        .font(Letters.second).foregroundStyle(Tint.text2).accessibilityIdentifier("trips.unread")
    }
  }

  private func open(_ row: RecordId) {
    Task { await stage.perform(TrackerRowSurface.open(row, in: model), card: nil) }
  }
}

/// One journey: its name and its days, its parts, and what does not fit together.
private struct TripView: View {
  let trip: Trip
  let next: String?
  let open: @MainActor @Sendable (RecordId) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(MarkedText.attributed(trip.name)).titleLetters().foregroundStyle(Tint.ink)
          .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        if let days = trip.days {
          Text(verbatim: days).font(Letters.second).foregroundStyle(Tint.text2)
        }
        if let next {
          Text(MarkedText.attributed(next)).font(Letters.message).foregroundStyle(Tint.ink)
            .fixedSize(horizontal: false, vertical: true).padding(.top, Space.xs)
            .accessibilityIdentifier("trip.next")
        }
      }
      KitRows(TripKit.view(trip), open: open)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("trip.\(trip.id)")
  }
}
