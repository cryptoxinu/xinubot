import Look
import SwiftUI
import WidgetKit
import XinuShared

/// The next part of a trip: what it is, when it starts by the clock there, and where.
struct NextTripWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "trip.next", provider: FileProvider<TripAhead>(surface: .nextTrip)
    ) { shown in
      WidgetPage(shown: shown) { NextTripPage(trip: $0.next, now: shown.date) }
    }
    .configurationDisplayName("Next Trip")
    .description("What comes next on your trip.")
    .supportedFamilies([.systemSmall])
  }
}

private struct NextTripPage: View {
  let trip: NextTrip?
  let now: Date

  var body: some View {
    if let trip, !trip.isOver(at: now) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Image(systemName: symbol(trip.kind)).font(Letters.kindSymbol).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
        Text(trip.place).font(Letters.row).foregroundStyle(Tint.ink).lineLimit(3)
        Text(trip.when).font(Letters.second).foregroundStyle(Tint.text2)
      }
    } else {
      Text("No trip ahead").font(Letters.row).foregroundStyle(Tint.ink)
    }
  }

  private func symbol(_ kind: String) -> String {
    switch kind {
    case "flight": "airplane"
    case "hotel": "bed.double"
    case "car": "car"
    default: "suitcase"
    }
  }
}
