import ActivityKit
import AppIntents
import Look
import SwiftUI
import WidgetKit
import XinuShared

/// Only the app knows which card still waits. Neither the lock screen nor the island gets its text, and only a call has a
/// button: the owner takes it over (R-697).
struct TaskActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TaskActivityAttributes.self) { context in
      LockedTask(context.state, isStale: context.isStale, who: context.attributes.who) {
        TakeOver(call: context.attributes.callId)
      }
      .activityBackgroundTint(Tint.canvas)
      .widgetURL(Self.link(context))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { TaskSign(context.state) }
        DynamicIslandExpandedRegion(.center) {
          IslandTask(context.state, isStale: context.isStale, who: context.attributes.who)
        }
        DynamicIslandExpandedRegion(.bottom) {
          if context.state.goesOn, !context.isStale { TakeOver(call: context.attributes.callId) }
        }
      } compactLeading: {
        Self.sign(context)
      } compactTrailing: {
        if context.attributes.callId == nil {
          Text(context.state.stepsDone, format: .number).font(Letters.digits)
            .accessibilityLabel("\(context.state.stepsDone) steps done")
        } else {
          Image(systemName: "phone").accessibilityHidden(true)
        }
      } minimal: {
        Self.sign(context)
      }
      .widgetURL(Self.link(context))
    }
  }

  private static func sign(_ context: ActivityViewContext<TaskActivityAttributes>) -> some View {
    let words =
      context.attributes.callId == nil ? context.state.words : context.state.callWords
    return Image(systemName: context.state.symbol).accessibilityLabel(Text(words))
  }

  private static func link(_ context: ActivityViewContext<TaskActivityAttributes>) -> URL? {
    let run = context.attributes
    if let call = run.callId { return URL(string: "xinubot://call/\(call)") }
    guard !context.isStale, context.state.state == "needs_owner" else {
      return URL(string: "xinubot://activity/\(run.threadId)")
    }
    return URL(string: "xinubot://thread/\(run.threadId)/run/\(run.runId)")
  }
}

private struct TakeOver: View {
  let call: String?

  var body: some View {
    if let call {
      Button(intent: TakeCallOver(call: call)) { TakeOverFace() }.buttonStyle(.plain)
    }
  }
}
