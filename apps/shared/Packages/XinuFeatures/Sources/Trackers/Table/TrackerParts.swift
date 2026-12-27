import XinuCards
import XinuProtocol

/// From a table in a talk to all rows of its tracker.
enum TrackerTablePart: CardPart {
  static let id = "trackers.table"
  static let kind = CardKind.table

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .table(let body) = card.body, let tracker = body.tracker,
      TrackerModel.isSlug(tracker)
    else { return [] }
    return [
      CardAction(
        id: "tracker.open",
        title: tracker == TripsSurface.tracker ? "Open your trips" : "Open the whole table",
        effect: TrackerSurface.open(tracker, space: body.space, record: body.records?.first))
    ]
  }
}

/// From a trip in a talk to the trip as it is by now.
enum TripCardPart: CardPart {
  static let id = "trackers.trip"
  static let kind = CardKind.trip

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .trip(let body) = card.body else { return [] }
    // Code that names the space has made it from rows of the tracker. On an older card the zone of a place says the same,
    // also where of a stay only the day is known.
    let own = body.segments.first {
      body.space != nil || PlaceTime.isOfPlace($0.start) || PlaceTime.isOfPlace($0.end)
    }
    guard let first = own else { return [] }
    return [
      CardAction(
        id: "trip.open", title: "Open the whole trip",
        effect: TripsSurface.open(
          space: body.space, trip: body.trip, record: first.recordId))
    ]
  }
}
