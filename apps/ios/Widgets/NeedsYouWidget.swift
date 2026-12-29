import Look
import SwiftUI
import WidgetKit
import XinuShared

/// The bots that wait for the owner, or "Nothing needs you".
struct NeedsYouWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "needs.you", provider: FileProvider(surface: .needsYou, example: NeedsYou.example)
    ) { shown in
      WidgetFace(shown.content, now: shown.date) { NeedsYouFace($0) }
        .containerBackground(Tint.canvas, for: .widget)
    }
    .configurationDisplayName("Needs You")
    .description("The bots that wait for you.")
    .supportedFamilies([.systemSmall])
  }
}
