import ActivityKit
import Look
import SwiftUI
import WidgetKit
import XinuShared

/// A run that the owner follows. There is no button in it: a tap opens the talk, where a card is answered. Anybody can
/// read the lock screen and open the island there, so no title of the work is in either.
struct TaskActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TaskActivityAttributes.self) { context in
      LockedTask(context.state, isStale: context.isStale)
        .activityBackgroundTint(Tint.canvas)
        .widgetURL(Self.link(context.attributes))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { TaskSign(context.state) }
        DynamicIslandExpandedRegion(.center) {
          IslandTask(context.state, isStale: context.isStale)
        }
      } compactLeading: {
        Image(systemName: context.state.symbol).accessibilityLabel(Text(context.state.words))
      } compactTrailing: {
        Text(context.state.stepsDone, format: .number).font(Letters.digits)
          .accessibilityLabel("\(context.state.stepsDone) steps done")
      } minimal: {
        Image(systemName: context.state.symbol).accessibilityLabel(Text(context.state.words))
      }
      .widgetURL(Self.link(context.attributes))
    }
  }

  private static func link(_ run: TaskActivityAttributes) -> URL? {
    URL(string: "xinubot://thread/\(run.threadId)")
  }
}
