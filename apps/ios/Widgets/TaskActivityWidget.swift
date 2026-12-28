import ActivityKit
import Look
import SwiftUI
import WidgetKit
import XinuShared

/// Only the app knows which card still waits. Neither the lock screen nor the island gets its text or a button.
struct TaskActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TaskActivityAttributes.self) { context in
      LockedTask(context.state, isStale: context.isStale)
        .activityBackgroundTint(Tint.canvas)
        .widgetURL(Self.link(context))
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
      .widgetURL(Self.link(context))
    }
  }

  private static func link(_ context: ActivityViewContext<TaskActivityAttributes>) -> URL? {
    let run = context.attributes
    guard !context.isStale, context.state.state == "needs_owner" else {
      return URL(string: "xinubot://activity/\(run.threadId)")
    }
    return URL(string: "xinubot://thread/\(run.threadId)/run/\(run.runId)")
  }
}
