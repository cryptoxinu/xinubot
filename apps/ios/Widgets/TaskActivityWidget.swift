import ActivityKit
import Look
import SwiftUI
import WidgetKit
import XinuShared

/// A run that the owner follows. There is no button in it: a tap opens the talk, where a card is answered.
struct TaskActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TaskActivityAttributes.self) { context in
      // Anybody can read the lock screen, so the title of the work is not there.
      HStack(spacing: Space.m) {
        Image(systemName: context.state.symbol).font(Letters.kindSymbol)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 0) {
          Text("Xinu Bot").font(Letters.row)
          TaskWords(state: context.state, isStale: context.isStale)
        }
        Spacer(minLength: 0)
      }
      .foregroundStyle(Tint.ink).padding(Space.card)
      .activityBackgroundTint(Tint.canvas)
      .widgetURL(Self.link(context.attributes))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Image(systemName: context.state.symbol).font(Letters.kindSymbol)
            .accessibilityHidden(true)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(spacing: 0) {
            Text(context.attributes.title).font(Letters.row).lineLimit(1).privacySensitive()
            TaskWords(state: context.state, isStale: context.isStale)
          }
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

private struct TaskWords: View {
  let state: TaskActivityAttributes.ContentState
  let isStale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(state.words)
      if isStale {
        Text("As of \(state.asOf, format: .dateTime.hour().minute())")
      } else if let total = state.stepsTotal {
        Text("Step \(state.stepsDone) of \(total)")
      } else if state.stepsDone > 0 {
        Text("^[\(state.stepsDone) step](inflect: true) done")
      }
    }
    .font(Letters.second).foregroundStyle(Tint.text2)
  }
}
