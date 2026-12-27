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
        effect: TrackerSurface.open(tracker, record: body.records?.first))
    ]
  }
}

/// From a trip in a talk to the trip as it is by now.
enum TripCardPart: CardPart {
  static let id = "trackers.trip"
  static let kind = CardKind.trip

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    // A segment without the zone of its place was not made from rows of the tracker.
    guard case .trip(let body) = card.body,
      let first = body.segments.first(where: {
        PlaceTime($0.start) != nil || PlaceTime($0.end) != nil
      })
    else { return [] }
    return [
      CardAction(
        id: "trip.open", title: "Open the whole trip",
        effect: TripsSurface.open(trip: body.trip, record: first.recordId))
    ]
  }
}
