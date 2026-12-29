import Look
import SwiftUI
import WidgetKit
import XinuShared

/// The next part of a trip: what it is, when it starts by the clock there, and where.
struct NextTripWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "trip.next",
      provider: FileProvider(surface: .nextTrip, example: TripAhead.example(at: .now))
    ) { shown in
      WidgetFace(shown.content, now: shown.date) { NextTripFace($0, now: shown.date) }
        .containerBackground(Tint.canvas, for: .widget)
    }
    .configurationDisplayName("Next Trip")
    .description("What comes next on your trip.")
    .supportedFamilies([.systemSmall])
  }
}
